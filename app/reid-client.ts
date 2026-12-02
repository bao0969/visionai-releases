'use client';

/**
 * The page's side of the body re-ID worker: which people to embed, one request
 * in flight, and enrolment crops. Owned by FaceIdentityClient, which feeds the
 * results into the same PersonIdentityTracker as the faces.
 */

import type { Rect } from './face-protocol.ts';
import { REID_MODEL } from './reid-assets.ts';
import type { BodyTarget, ReidBackend, ReidWorkerRequest, ReidWorkerResponse } from './reid-protocol.ts';
import { frontOcclusion } from '../lib/ai/reid-pipeline.ts';

export type ReidStatus = 'idle' | 'loading' | 'ready' | 'failed';

/** Every person is re-embedded about this often (one batch covers up to REID_MAX_TARGETS). */
export const REID_MIN_INTERVAL_MS = 450;
export const REID_MAX_TARGETS = 8;
/** A crop more than this share covered by someone in front says too little about its own person. */
export const REID_MAX_OCCLUSION = 0.3;
const WATCHDOG_MS = 15_000;
const LOAD_TIMEOUT_MS = 60_000;

type PersonBox = Readonly<{ trackId?: number; x1: number; y1: number; x2: number; y2: number }>;

/** Clean whole-body crops of tracked people, oldest-embedded first, in bitmap
 * pixels (`scale` = bitmap px per frame px). People mostly hidden behind
 * someone nearer the camera are left out: their crop shows the other person. */
export function planBodyTargets(
  people: readonly PersonBox[],
  scale: number,
  bitmapWidth: number,
  bitmapHeight: number,
  lastBodyAt: (trackId: number) => number,
  max = REID_MAX_TARGETS,
): BodyTarget[] {
  const tracked = people.filter((p): p is PersonBox & { trackId: number } => typeof p.trackId === 'number' && p.x2 - p.x1 > 4 && p.y2 - p.y1 > 8);
  const clean = tracked.filter((person) => frontOcclusion(person, tracked.filter((other) => other !== person)) <= REID_MAX_OCCLUSION);
  return [...clean]
    .sort((a, b) => lastBodyAt(a.trackId) - lastBodyAt(b.trackId) || a.trackId - b.trackId)
    .slice(0, max)
    .map((p) => {
      const x = Math.max(0, Math.floor(p.x1 * scale)), y = Math.max(0, Math.floor(p.y1 * scale));
      const right = Math.min(bitmapWidth, Math.ceil(p.x2 * scale)), bottom = Math.min(bitmapHeight, Math.ceil(p.y2 * scale));
      return { trackId: p.trackId, body: { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) } };
    });
}

type Handlers = Readonly<{
  onAvailable: (available: boolean) => void;
  onBodies: (message: Extract<ReidWorkerResponse, { type: 'result' }>) => void;
}>;

export class BodyReidClient {
  private worker: Worker | null = null;
  private status: ReidStatus = 'idle';
  private inFlight = false;
  private sentAt = -Infinity;
  private lastError: string | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  private lastBody = new Map<number, number>();
  private requestSeq = 0;
  private waiters = new Map<number, (embeddings: (Float32Array | null)[] | null) => void>();
  private readyWaiters: (() => void)[] = [];
  backend: ReidBackend | null = null;
  latencyMs: number | null = null;
  runs = 0;

  private readonly currentGeneration: () => number;
  private readonly nowMs: () => number;
  private readonly handlers: Handlers;

  constructor(currentGeneration: () => number, nowMs: () => number, handlers: Handlers) {
    this.currentGeneration = currentGeneration;
    this.nowMs = nowMs;
    this.handlers = handlers;
  }

  get state(): ReidStatus { return this.status; }
  get error(): string | null { return this.lastError; }

  start(): void {
    if (this.worker) return;
    try {
      this.worker = new Worker(new URL('./reid-worker.ts', import.meta.url), { type: 'module', name: 'visionai-reid' });
    } catch (reason) {
      this.fail(reason);
      return;
    }
    this.status = 'loading';
    const worker = this.worker;
    worker.addEventListener('message', (event) => { if (this.worker === worker) this.onMessage(event); });
    worker.addEventListener('error', (event) => { if (this.worker === worker) this.fail(event.message || 'Worker re-ID lỗi.'); });
    this.loadTimer = setTimeout(() => this.fail('Model dáng người tải quá lâu.'), LOAD_TIMEOUT_MS);
    this.post({ type: 'init', model: { url: REID_MODEL.url, sha256: REID_MODEL.sha256 } });
  }

  private post(message: ReidWorkerRequest, transfer: Transferable[] = []) { this.worker?.postMessage(message, transfer); }

  private fail(reason: unknown) {
    const wasReady = this.status === 'ready';
    this.status = 'failed';
    this.lastError = reason instanceof Error ? reason.message : String(reason);
    this.inFlight = false;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = null;
    if (this.loadTimer) clearTimeout(this.loadTimer);
    this.loadTimer = null;
    this.worker?.terminate();
    this.worker = null;
    for (const resolve of this.readyWaiters.splice(0)) resolve();
    for (const resolve of this.waiters.values()) resolve(null);
    this.waiters.clear();
    if (wasReady) this.handlers.onAvailable(false);
  }

  readyForFrame(): boolean {
    return this.status === 'ready' && !this.inFlight && this.nowMs() - this.sentAt >= REID_MIN_INTERVAL_MS;
  }

  lastBodyAt(trackId: number): number { return this.lastBody.get(trackId) ?? -Infinity; }

  /** Embed these people in this bitmap (transferred; the worker closes it). */
  offer(bitmap: ImageBitmap, captureTime: number, targets: readonly BodyTarget[], trackingEpoch: number): void {
    if (!this.readyForFrame() || !targets.length) { bitmap.close(); return; }
    this.inFlight = true;
    this.sentAt = this.nowMs();
    for (const target of targets) this.lastBody.set(target.trackId, captureTime);
    while (this.lastBody.size > 256) this.lastBody.delete(this.lastBody.keys().next().value!);
    this.post({ type: 'frame', generation: this.currentGeneration(), trackingEpoch, captureTime, targets, bitmap }, [bitmap]);
    this.watchdog = setTimeout(() => this.fail('Worker dáng người không phản hồi.'), WATCHDOG_MS);
  }

  /** Body embeddings of regions of one image (enrolment). Null when the model is unavailable. */
  async embed(bitmap: ImageBitmap, regions: readonly Rect[]): Promise<(Float32Array | null)[] | null> {
    this.start();
    if (this.status === 'loading') await new Promise<void>((resolve) => this.readyWaiters.push(resolve));
    if (this.status !== 'ready') { bitmap.close(); return null; }
    const requestId = ++this.requestSeq;
    return new Promise((resolve) => {
      this.waiters.set(requestId, resolve);
      this.post({ type: 'embed', requestId, bitmap, regions }, [bitmap]);
    });
  }

  resetTracks(): void { this.lastBody.clear(); }

  private onMessage = (event: MessageEvent<ReidWorkerResponse>) => {
    const message = event.data;
    if (message.type === 'ready') {
      if (this.loadTimer) clearTimeout(this.loadTimer);
      this.loadTimer = null;
      this.status = 'ready';
      this.backend = message.backend;
      for (const resolve of this.readyWaiters.splice(0)) resolve();
      this.handlers.onAvailable(true);
      return;
    }
    if (message.type === 'embedded') {
      this.waiters.get(message.requestId)?.(message.embeddings as (Float32Array | null)[]);
      this.waiters.delete(message.requestId);
      return;
    }
    if (message.type === 'error') {
      if (message.phase === 'init') this.fail(message.message);
      else if (message.phase === 'embed' && message.requestId !== undefined) {
        this.waiters.get(message.requestId)?.(null);
        this.waiters.delete(message.requestId);
      } else {
        this.inFlight = false;
        if (this.watchdog) clearTimeout(this.watchdog);
        this.watchdog = null;
        this.lastError = message.message;
      }
      return;
    }
    this.inFlight = false;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = null;
    if (message.generation !== this.currentGeneration()) return;
    this.runs += 1;
    this.latencyMs = message.latencyMs;
    this.handlers.onBodies(message);
  };

  stop(): void {
    this.fail('Đã dừng.');
    this.status = 'idle';
  }
}
