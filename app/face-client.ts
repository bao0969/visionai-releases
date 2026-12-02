'use client';

/**
 * The page's side of the face worker: decides whom to look at, throttles
 * requests to one in flight, feeds results into the PersonIdentityTracker and
 * runs enrolment captures.
 */

import { FACE_DETECTOR_MODEL, FACE_EMBEDDING_MODEL } from './face-assets.ts';
import { overlappingFaceTracks, type FaceTarget, type FaceWorkerRequest, type FaceWorkerResponse, type Rect } from './face-protocol.ts';
import { PersonIdentityTracker, type KnownPerson } from '../lib/ai/person-identity.ts';
import { BodyReidClient } from './reid-client.ts';

export type FaceClientStatus = 'idle' | 'loading' | 'ready' | 'failed';
export type EnrollResult = { embedding: Float32Array | null; quality?: number | null; reason: string | null };
/** Minimum AdaFace quality (feature norm) for an enrolment sample; see reports/person-reid-20261130.md. */
export const FACE_ENROLL_QUALITY_MIN = 17;

/** At most this many people per run: each costs one YuNet + one SFace pass.
 * Bodies are embedded separately (app/reid-client.ts), up to 8 per run. */
export const FACE_MAX_TARGETS = 5;
export const FACE_MIN_INTERVAL_MS = 700;
/** An unnamed person counts as if last looked at this much earlier. */
export const UNNAMED_HEAD_START_MS = 1_500;
const WATCHDOG_MS = 15_000;
/** First load fetches and hashes ~130 MB of AdaFace weights. */
const LOAD_TIMEOUT_MS = 180_000;

type PersonBox = Readonly<{ trackId?: number; x1: number; y1: number; x2: number; y2: number }>;

/** Head and body regions of each tracked person, in bitmap pixels (`scale` = bitmap px per frame px).
 * The person whose face was looked at longest ago goes first, with a head
 * start for people not yet named by face. A strict "unnamed first" order let
 * stray partial boxes take every slot, so a named track that now followed
 * someone else was not re-checked for seconds. */
export function planFaceTargets(
  people: readonly PersonBox[],
  scale: number,
  bitmapWidth: number,
  bitmapHeight: number,
  needsFace: (trackId: number) => boolean,
  lastScanAt: (trackId: number) => number,
  skeletonFor: (trackId: number) => readonly (readonly [number, number, number])[] | null = () => null,
  max = FACE_MAX_TARGETS,
): FaceTarget[] {
  const clip = (r: Rect): Rect => {
    const x = Math.max(0, Math.floor(r.x)), y = Math.max(0, Math.floor(r.y));
    return { x, y, width: Math.max(1, Math.min(bitmapWidth, Math.ceil(r.x + r.width)) - x), height: Math.max(1, Math.min(bitmapHeight, Math.ceil(r.y + r.height)) - y) };
  };
  const tracked = people.filter((p): p is PersonBox & { trackId: number } => typeof p.trackId === 'number' && p.x2 - p.x1 > 8 && p.y2 - p.y1 > 16);
  const due = (p: { trackId: number }) => lastScanAt(p.trackId) - (needsFace(p.trackId) ? UNNAMED_HEAD_START_MS : 0);
  const ordered = [...tracked].sort((a, b) => due(a) - due(b) || a.trackId - b.trackId).slice(0, max);
  return ordered.map((p) => {
    const x = p.x1 * scale, y = p.y1 * scale, w = (p.x2 - p.x1) * scale, h = (p.y2 - p.y1) * scale;
    // The head is in the top of the box for a standing person and still near the
    // top for a seated one; half the height covers both, padded sideways for a turned head.
    const headHeight = Math.min(h, Math.max(0.5 * h, 0.9 * w));
    return {
      trackId: p.trackId,
      head: clip({ x: x - 0.15 * w, y: y - 0.05 * h, width: 1.3 * w, height: headHeight + 0.05 * h }),
      body: clip({ x, y, width: w, height: h }),
      skeleton: skeletonFor(p.trackId)?.map(([jx, jy, v]) => [jx * scale, jy * scale, v] as const) ?? null,
    };
  });
}

export class FaceIdentityClient {
  readonly identity = new PersonIdentityTracker();
  private worker: Worker | null = null;
  private status: FaceClientStatus = 'idle';
  private inFlight = false;
  private epoch = 0;
  private sentAt = 0;
  private lastError: string | null = null;
  private runs = 0;
  private facesSeen = 0;
  private latencyMs: number | null = null;
  private lastScan = new Map<number, number>();
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  private enrollSeq = 0;
  private enrollWaiters = new Map<number, (result: EnrollResult) => void>();
  private readyWaiters: (() => void)[] = [];
  private readonly currentGeneration: () => number;
  private readonly nowMs: () => number;
  /** Body re-ID (OSNet) in its own worker; feeds `identity` like the faces do. */
  readonly body: BodyReidClient;
  private bodiesSeen = 0;

  constructor(currentGeneration: () => number, nowMs: () => number) {
    this.currentGeneration = currentGeneration;
    this.nowMs = nowMs;
    this.body = new BodyReidClient(currentGeneration, nowMs, {
      onAvailable: (available) => this.identity.setBodyAvailable(available),
      onBodies: (message) => {
        if (message.trackingEpoch !== this.epoch) return;
        const bodies = message.bodies.filter(({ trackId, embedding }) => embedding && this.identity.hasPosition(trackId));
        const active = new Set(bodies.map(({ trackId }) => trackId));
        for (const { trackId, embedding } of bodies) {
          this.bodiesSeen += 1;
          this.identity.observeBody(trackId, embedding!, message.captureTime, active);
        }
      },
    });
  }

  get state(): FaceClientStatus { return this.status; }

  start(): void {
    this.body.start();
    if (this.worker) return;
    try {
      this.worker = new Worker(new URL('./face-worker.ts', import.meta.url), { type: 'module', name: 'visionai-face' });
    } catch (reason) {
      this.fail(reason);
      return;
    }
    this.status = 'loading';
    const worker = this.worker;
    worker.addEventListener('message', (event) => { if (this.worker === worker) this.onMessage(event); });
    worker.addEventListener('error', (event) => {
      if (this.worker === worker) this.fail(event.message || 'Worker khuôn mặt lỗi.');
    });
    this.loadTimer = setTimeout(() => this.fail('Model khuôn mặt tải quá lâu.'), LOAD_TIMEOUT_MS);
    this.post({ type: 'init', detector: { url: FACE_DETECTOR_MODEL.url, sha256: FACE_DETECTOR_MODEL.sha256 },
      embedder: { url: FACE_EMBEDDING_MODEL.url, sha256: FACE_EMBEDDING_MODEL.sha256,
        externalData: FACE_EMBEDDING_MODEL.externalData.map(({ path, url, sha256 }) => ({ path, url, sha256 })) } });
  }

  setPeople(people: readonly KnownPerson[]): void { this.identity.setPeople(people); }

  private post(message: FaceWorkerRequest, transfer: Transferable[] = []) { this.worker?.postMessage(message, transfer); }

  private fail(reason: unknown) {
    this.status = 'failed';
    this.lastError = reason instanceof Error ? reason.message : String(reason);
    this.inFlight = false;
    this.clearFrameWatchdog();
    if (this.loadTimer) clearTimeout(this.loadTimer);
    this.loadTimer = null;
    this.worker?.terminate();
    this.worker = null;
    this.resetTracks();
    for (const resolve of this.readyWaiters.splice(0)) resolve();
    for (const resolve of this.enrollWaiters.values()) resolve({ embedding: null, reason: this.lastError });
    this.enrollWaiters.clear();
  }

  private clearFrameWatchdog(): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = null;
  }

  get trackingEpoch(): number { return this.epoch; }

  readyForFrame(): boolean {
    return this.status === 'ready' && !this.inFlight && this.nowMs() - this.sentAt >= FACE_MIN_INTERVAL_MS;
  }

  /** Look at the given people in this bitmap (transferred; the worker closes it). */
  offer(bitmap: ImageBitmap, captureTime: number, targets: readonly FaceTarget[], trackingEpoch: number): void {
    if (trackingEpoch !== this.epoch || !this.readyForFrame() || !targets.length) { bitmap.close(); return; }
    this.inFlight = true;
    this.sentAt = this.nowMs();
    for (const target of targets) this.lastScan.set(target.trackId, captureTime);
    if (this.lastScan.size > 256) this.lastScan.delete(this.lastScan.keys().next().value!);
    this.post({ type: 'frame', generation: this.currentGeneration(), trackingEpoch, captureTime, targets, bitmap }, [bitmap]);
    this.watchdog = setTimeout(() => this.fail('Worker khuôn mặt không phản hồi.'), WATCHDOG_MS);
  }

  /** When this track's face was last looked for (capture time), or -Infinity. */
  lastScanAt(trackId: number): number { return this.lastScan.get(trackId) ?? -Infinity; }

  /** Embedding of the one clear face in an image (camera frame or uploaded photo). */
  async enroll(bitmap: ImageBitmap): Promise<EnrollResult> {
    this.start();
    if (this.status === 'loading') await new Promise<void>((resolve) => this.readyWaiters.push(resolve));
    if (this.status !== 'ready') { bitmap.close(); return { embedding: null, reason: this.lastError ?? 'Model khuôn mặt chưa sẵn sàng.' }; }
    const requestId = ++this.enrollSeq;
    return new Promise((resolve) => {
      this.enrollWaiters.set(requestId, resolve);
      this.post({ type: 'enroll', requestId, bitmap }, [bitmap]);
    });
  }

  private onMessage = (event: MessageEvent<FaceWorkerResponse>) => {
    const message = event.data;
    if (message.type === 'ready') {
      if (this.loadTimer) clearTimeout(this.loadTimer);
      this.loadTimer = null;
      this.status = 'ready';
      for (const resolve of this.readyWaiters.splice(0)) resolve();
      return;
    }
    if (message.type === 'enrolled') {
      const quality = message.quality ?? null;
      // A sample enrolled from a blurred or turned face would match too many people.
      const tooPoor = message.embedding && quality !== null && quality < FACE_ENROLL_QUALITY_MIN;
      this.enrollWaiters.get(message.requestId)?.(tooPoor
        ? { embedding: null, quality, reason: 'Ảnh khuôn mặt chưa đủ rõ để đăng ký (mờ, tối hoặc quay nghiêng). Nhìn thẳng, đủ sáng, lại gần hơn.' }
        : { embedding: message.embedding, quality, reason: message.reason });
      this.enrollWaiters.delete(message.requestId);
      return;
    }
    if (message.type === 'error') {
      if (message.phase === 'init') {
        this.fail(message.message);
      } else if (message.phase === 'enroll' && message.requestId !== undefined) {
        this.enrollWaiters.get(message.requestId)?.({ embedding: null, reason: message.message });
        this.enrollWaiters.delete(message.requestId);
      } else {
        this.inFlight = false;
        this.clearFrameWatchdog();
        this.lastError = message.message;
      }
      return;
    }
    // result
    this.inFlight = false;
    this.clearFrameWatchdog();
    if (message.generation !== this.currentGeneration() || message.trackingEpoch !== this.epoch) return;
    this.runs += 1;
    this.latencyMs = message.latencyMs;
    const tracks = message.tracks.filter(({ trackId }) => this.identity.hasPosition(trackId));
    const active = new Set(tracks.map(({ trackId }) => trackId));
    const sharedFace = overlappingFaceTracks(message.tracks);
    const usableTracks = tracks.filter(({ trackId, ambiguous }) => {
      if (!ambiguous && !sharedFace.has(trackId)) return true;
      this.identity.observeAmbiguousFace(trackId, message.captureTime);
      return false;
    });
    const evidence = usableTracks.flatMap(({ trackId, embedding, faceQuality }) => embedding ? [{ trackId, embedding, quality: faceQuality ?? null }] : []);
    this.facesSeen += evidence.length;
    const blocked = this.identity.observeFaces(evidence, message.captureTime);
    for (const track of usableTracks) {
      if (!blocked.has(track.trackId) && track.upper && track.lower) {
        this.identity.observeAppearance(track.trackId, { upper: track.upper, lower: track.lower }, message.captureTime, active);
      }
    }
  };

  /** Track ids are about to be reissued (camera switch, tracker reset). */
  resetTracks(): void {
    this.epoch += 1;
    this.identity.resetTracks();
    this.lastScan.clear();
    this.body.resetTracks();
  }

  describe(): string {
    if (this.status === 'failed') return `lỗi: ${this.lastError ?? 'không rõ'}`;
    if (this.status !== 'ready') return this.status === 'loading' ? 'đang tải model khuôn mặt' : 'chưa chạy';
    const seen = this.identity.identities().map(([trackId, identity]) => {
      if (identity.kind === 'stranger') return `người lạ #${trackId}`;
      if (identity.contested) return `đang xác nhận #${trackId}`;
      const how = identity.source === 'face' ? 'khuôn mặt' : identity.source === 'continuity' ? 'nối tiếp'
        : identity.source === 'body' ? 'dáng người' : 'trang phục';
      return `${identity.source === 'appearance' ? 'có thể ' : ''}${identity.name} #${trackId} (${how})`;
    });
    const body = this.body.state === 'ready'
      ? ` · dáng người: ${this.bodiesSeen} mẫu (${this.body.backend === 'webgpu' ? 'GPU' : 'CPU'}${this.body.latencyMs === null ? '' : `, ${Math.round(this.body.latencyMs)} ms/lần`})`
      : this.body.state === 'loading' ? ' · đang tải model dáng người'
        : this.body.state === 'failed' ? ` · dáng người tắt (${this.body.error ?? 'lỗi'}), dùng màu trang phục` : '';
    return (seen.length ? `Đang thấy: ${seen.join(', ')} · ` : '')
      + `${this.identity.enrolledCount} người đã đăng ký · ${this.runs} lần quét · ${this.facesSeen} khuôn mặt rõ`
      + (this.latencyMs === null ? '' : ` · ${Math.round(this.latencyMs)} ms/lần`) + body;
  }

  stop(): void {
    this.fail('Đã dừng.');
    this.status = 'idle';
    this.body.stop();
  }
}

/** Display copy for drawing: a known person's name (and how it was decided)
 * appended to their box label. Frame evidence and decisions keep the original
 * detections. */
export function identityOverlay<T extends { trackId?: number; label: string }>(
  detections: readonly T[],
  identityOf: (trackId: number) => import('../lib/ai/person-identity.ts').TrackIdentity | null,
): T[] {
  return detections.map((detection) => {
    if (typeof detection.trackId !== 'number') return detection;
    const identity = identityOf(detection.trackId);
    if (!identity) return detection;
    const tag = identity.kind === 'stranger' ? 'Người lạ'
      : identity.contested ? 'Đang xác nhận khuôn mặt'
        : identity.source === 'appearance' ? `${identity.name}? (trang phục)`
          : identity.source === 'body' ? `${identity.name} (dáng người)` : identity.name;
    return { ...detection, label: `${detection.label} · ${tag}` };
  });
}
