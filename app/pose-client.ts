'use client';

/**
 * The page's side of the pose worker — shadow only.
 *
 * It measures and counts. It returns nothing the alert path reads: no label,
 * no box, no verdict the decision engine sees. The only output is a tally for
 * the diagnostics panel.
 *
 * Reuses the knife worker's send and restart rules (planKnifeFrame,
 * planKnifeRestart) with pose's own interval. They were written generically and
 * are already tested; a second copy would be two rules that drift.
 */

import { classifyPosePosture, type PoseLandmark } from '../lib/ai/pose-posture.ts';
import { POSE_MODEL, POSE_RUNTIME } from './pose-assets';
import {
  POSE_LANDMARK_COUNT,
  POSE_LANDMARK_STRIDE,
  type PoseWorkerRequest,
  type PoseWorkerResponse,
} from './pose-protocol';
import {
  addTallies,
  describePoseShadow,
  EMPTY_TALLY,
  POSE_MIN_INTERVAL_MS,
  tallyPoseShadow,
  type PoseShadowTally,
  type PoseTarget,
} from './pose-shadow';
import { planKnifeFrame, planKnifeRestart, type KnifeWorkerStatus } from './knife-worker-policy';

type Pending = Readonly<{
  generation: number;
  frameId: number;
  frame: Readonly<{ width: number; height: number }>;
  targets: readonly PoseTarget[];
}>;

const LATENCY_WINDOW = 40;

export class PoseShadowClient {
  private worker: Worker | null = null;
  private status: KnifeWorkerStatus = 'unavailable';
  private inFlight = false;
  private lastSentAtMs = 0;
  /** The heuristic labels of the frame now being measured. One run at a time,
   * so one slot is enough — and pairing by frame is what makes the comparison
   * about identical pixels. */
  private pending: Pending | null = null;
  private tally: PoseShadowTally = EMPTY_TALLY;
  private latencies: number[] = [];
  private restarts = 0;
  private lastFailureAtMs = 0;
  private errors = 0;
  private lastError: string | null = null;

  constructor(
    private readonly currentGeneration: () => number,
    private readonly nowMs: () => number,
  ) {}

  start(): void {
    if (this.worker) return;
    try {
      this.worker = new Worker(new URL('./pose-worker.ts', import.meta.url), {
        type: 'module',
        name: 'visionai-pose',
      });
    } catch (reason) {
      this.status = 'failed';
      this.lastError = reason instanceof Error ? reason.message : String(reason);
      this.errors += 1;
      return;
    }
    this.status = 'loading';
    this.worker.addEventListener('message', this.onMessage);
    this.worker.addEventListener('error', this.onWorkerError);
    this.post({
      type: 'init',
      modelUrl: POSE_MODEL.url,
      sha256: POSE_MODEL.sha256,
      loaderUrl: POSE_RUNTIME.loaderUrl,
      wasmUrl: POSE_RUNTIME.wasmUrl,
    });
  }

  private post(request: PoseWorkerRequest, transfer: Transferable[] = []) {
    this.worker?.postMessage(request, transfer);
  }

  private onMessage = (event: MessageEvent<PoseWorkerResponse>) => {
    const message = event.data;
    if (message.type === 'ready') {
      this.status = 'ready';
      return;
    }
    if (message.type === 'error') {
      this.errors += 1;
      this.lastError = message.message;
      if (message.phase === 'frame') {
        this.inFlight = false;
        this.pending = null;
        return;
      }
      this.handleFatal();
      return;
    }

    this.inFlight = false;
    const pending = this.pending;
    this.pending = null;
    // Age does not matter for a comparison — both answers describe the same
    // frame. A different camera run does: those people are gone.
    if (!pending || pending.frameId !== message.frameId
      || message.generation !== this.currentGeneration()) return;

    this.latencies.push(message.latencyMs);
    if (this.latencies.length > LATENCY_WINDOW) this.latencies.shift();

    const perPose = POSE_LANDMARK_COUNT * POSE_LANDMARK_STRIDE;
    const pairs = pending.targets.flatMap((target, index) => {
      if (!message.found[index]) {
        return [{ heuristic: target.heuristic, pose: { posture: 'unknown' as const, reason: 'no-pose-found' as const, kneeDrop: null } }];
      }
      const landmarks: PoseLandmark[] = [];
      for (let j = 0; j < POSE_LANDMARK_COUNT; j += 1) {
        const at = index * perPose + j * POSE_LANDMARK_STRIDE;
        landmarks.push({ x: message.landmarks[at], y: message.landmarks[at + 1], visibility: message.landmarks[at + 2] });
      }
      return [{ heuristic: target.heuristic, pose: classifyPosePosture(landmarks, pending.frame, target.box) }];
    });
    this.tally = addTallies(this.tally, tallyPoseShadow(pairs));
  };

  private onWorkerError = (event: ErrorEvent) => {
    this.errors += 1;
    this.lastError = event.message || 'Worker pose lỗi.';
    this.handleFatal();
  };

  private handleFatal() {
    this.inFlight = false;
    this.pending = null;
    this.teardownWorker();
    const decision = planKnifeRestart({
      restarts: this.restarts,
      nowMs: this.nowMs(),
      lastFailureAtMs: this.lastFailureAtMs,
    });
    this.lastFailureAtMs = this.nowMs();
    if (decision !== 'restart') {
      this.status = 'failed';
      return;
    }
    this.restarts += 1;
    this.status = 'loading';
    this.start();
  }

  private teardownWorker() {
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.removeEventListener('message', this.onMessage);
    worker.removeEventListener('error', this.onWorkerError);
    worker.terminate();
  }

  /** Offer a frame and the people in it. Drops it when a run is still out or
   * the interval has not passed. Never throws, never blocks the caller. */
  offer(
    source: CanvasImageSource,
    frame: Readonly<{ generation: number; frameId: number; captureTime: number; width: number; height: number }>,
    targets: readonly PoseTarget[],
  ): void {
    if (!targets.length) return;
    const decision = planKnifeFrame({
      status: this.status,
      inFlight: this.inFlight,
      nowMs: this.nowMs(),
      lastSentAtMs: this.lastSentAtMs,
      minIntervalMs: POSE_MIN_INTERVAL_MS,
    });
    if (decision !== 'send') return;

    this.inFlight = true;
    this.lastSentAtMs = this.nowMs();
    this.pending = {
      generation: frame.generation,
      frameId: frame.frameId,
      frame: { width: frame.width, height: frame.height },
      targets,
    };
    void createImageBitmap(source)
      .then((bitmap) => {
        if (!this.worker || frame.generation !== this.currentGeneration()) {
          bitmap.close();
          this.inFlight = false;
          this.pending = null;
          return;
        }
        this.post({
          type: 'frame',
          generation: frame.generation,
          frameId: frame.frameId,
          captureTime: frame.captureTime,
          bitmap,
          crops: targets.map((target) => target.crop),
        }, [bitmap]);
      })
      .catch((reason) => {
        this.inFlight = false;
        this.pending = null;
        this.errors += 1;
        this.lastError = reason instanceof Error ? reason.message : String(reason);
      });
  }

  describe(): string {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const p50 = sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]) : null;
    return describePoseShadow({ status: this.status, tally: this.tally, p50LatencyMs: p50, lastError: this.lastError });
  }

  stop(): void {
    if (this.worker) this.post({ type: 'stop' });
    this.teardownWorker();
    this.status = 'unavailable';
    this.inFlight = false;
    this.pending = null;
    this.lastSentAtMs = 0;
  }
}
