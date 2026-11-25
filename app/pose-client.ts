'use client';

/**
 * The page's side of the pose worker.
 *
 * Two outputs. `verdictFor()` hands the posture stabilizer the newest joint-based
 * verdict for a tracked person, which lib/ai/posture-fusion.ts prefers over the
 * box heuristic while it is fresh. Everything else is a tally of pose against
 * the box heuristic for the diagnostics panel. A worker that is loading, failed,
 * slow or restarting simply has no fresh verdicts, and posture falls back to
 * the box exactly as before pose existed.
 *
 * Reuses the knife worker's send and restart rules (planKnifeFrame,
 * planKnifeRestart) with pose's own interval. They were written generically and
 * are already tested; a second copy would be two rules that drift.
 */

import { handPoints, type HandPoint } from '../lib/ai/hand-evidence.ts';
import { classifyPosePosture, type PoseLandmark } from '../lib/ai/pose-posture.ts';
import { POSE_VERDICT_MAX_AGE_MS, freshPoseVerdict, type TrackPoseVerdict } from '../lib/ai/posture-fusion.ts';
import { POSE_MODEL, POSE_RUNTIME } from './pose-assets.ts';
import {
  POSE_LANDMARK_COUNT,
  POSE_LANDMARK_STRIDE,
  type PoseWorkerRequest,
  type PoseWorkerResponse,
} from './pose-protocol.ts';
import {
  addTrackComparisons,
  addTallies,
  describePoseShadow,
  EMPTY_TALLY,
  POSE_MIN_INTERVAL_MS,
  POSE_FRAME_TIMEOUT_MS,
  POSE_INIT_TIMEOUT_MS,
  POSE_COMPUTE_BUDGET_MS,
  POSE_OVER_BUDGET_BACKOFF_MS,
  isCurrentPoseResult,
  tallyPoseShadow,
  type PoseComparisonPair,
  type PoseShadowTally,
  type PoseTarget,
  type PoseTrackComparison,
} from './pose-shadow.ts';
import { KNIFE_RESTART_COOLDOWN_MS, planKnifeFrame, planKnifeRestart, type KnifeWorkerStatus } from './knife-worker-policy.ts';
import type { ActionShadowSink } from './action-shadow-client.ts';
import type { ActionSkeleton } from '../lib/ai/action-features.ts';

export type PoseClientOptions = Readonly<{
  /** Shorter than POSE_MIN_INTERVAL_MS only for the action shadow, which needs
   * several skeletons a second. The over-budget back-off still applies. */
  minIntervalMs?: number;
  /** Receives every run's skeletons by track. Counting only; see lib/ai/action-shadow.ts. */
  actionShadow?: ActionShadowSink;
}>;

type Pending = Readonly<{
  generation: number;
  frameId: number;
  captureTime: number;
  frame: Readonly<{ width: number; height: number }>;
  targets: readonly PoseTarget[];
}>;

const LATENCY_WINDOW = 40;
/** Verdicts are kept per track id; bounded so a long run with many passers-by
 * cannot grow the map without limit. */
const MAX_TRACK_VERDICTS = 64;
/** Hands move far faster than a posture changes. Pose runs about once a second,
 * so a hand older than this is where the hand was, not where it is. */
export const POSE_HANDS_MAX_AGE_MS = 1_500;

export class PoseClient {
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
  private trackComparisons = new Map<number, PoseTrackComparison>();
  private verdicts = new Map<number, TrackPoseVerdict>();
  private hands = new Map<number, { points: HandPoint[][]; observedAt: number }>();
  private skeletons = new Map<number, { skeleton: ActionSkeleton; observedAt: number }>();
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAtMs = 0;
  private invalidated = false;
  private timeouts = 0;
  private staleResults = 0;
  private overBudgetFrames = 0;
  private nextAllowedAtMs = 0;
  private restarts = 0;
  private lastFailureAtMs = 0;
  private errors = 0;
  private lastError: string | null = null;
  private readonly currentGeneration: () => number;
  private readonly nowMs: () => number;
  private readonly minIntervalMs: number;
  private readonly actionShadow: ActionShadowSink | null;

  constructor(
    currentGeneration: () => number,
    nowMs: () => number,
    options: PoseClientOptions = {},
  ) {
    this.currentGeneration = currentGeneration;
    this.nowMs = nowMs;
    this.minIntervalMs = options.minIntervalMs ?? POSE_MIN_INTERVAL_MS;
    this.actionShadow = options.actionShadow ?? null;
  }

  start(): void {
    if (this.worker || this.retryTimer) return;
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
    this.armWatchdog(POSE_INIT_TIMEOUT_MS, 'Khởi tạo pose quá thời gian.');
    try {
      this.post({
        type: 'init',
        modelUrl: POSE_MODEL.url,
        sha256: POSE_MODEL.sha256,
        loaderUrl: POSE_RUNTIME.loaderUrl,
        wasmUrl: POSE_RUNTIME.wasmUrl,
      });
    } catch (reason) {
      this.recordError(reason);
      this.handleFatal();
    }
  }

  private post(request: PoseWorkerRequest, transfer: Transferable[] = []) {
    this.worker?.postMessage(request, transfer);
  }

  private clearWatchdog() {
    if (this.watchdog !== null) clearTimeout(this.watchdog);
    this.watchdog = null;
  }

  private armWatchdog(ms: number, reason: string) {
    this.clearWatchdog();
    this.watchdog = setTimeout(() => {
      this.watchdog = null;
      this.timeouts += 1;
      this.lastError = reason;
      this.handleFatal();
    }, ms);
  }

  private recordError(reason: unknown) {
    this.errors += 1;
    this.lastError = reason instanceof Error ? reason.message : String(reason);
  }

  private onMessage = (event: MessageEvent<PoseWorkerResponse>) => {
    const message = event.data;
    if (message.type === 'ready') {
      if (this.status !== 'loading') return;
      this.clearWatchdog();
      this.status = 'ready';
      return;
    }
    if (message.type === 'error') {
      if (message.phase === 'frame' && (!this.pending
        || message.frameId !== this.pending.frameId
        || message.generation !== this.pending.generation)) return;
      this.recordError(message.message);
      if (message.phase === 'frame') {
        this.clearWatchdog();
        this.inFlight = false;
        this.pending = null;
        return;
      }
      this.handleFatal();
      return;
    }

    const pending = this.pending;
    if (!pending || pending.frameId !== message.frameId
      || pending.generation !== message.generation) return;
    this.clearWatchdog();
    this.inFlight = false;
    this.pending = null;
    if (this.invalidated || !isCurrentPoseResult(pending, message, this.currentGeneration(), this.nowMs())) {
      this.staleResults += 1;
      return;
    }

    const perPose = POSE_LANDMARK_COUNT * POSE_LANDMARK_STRIDE;
    if (!Number.isFinite(message.latencyMs) || message.latencyMs < 0
      || !(message.found instanceof Uint8Array)
      || !(message.landmarks instanceof Float32Array)
      || message.found.length !== pending.targets.length
      || message.landmarks.length !== pending.targets.length * perPose) {
      this.recordError('Worker pose trả kết quả sai kích thước hoặc độ trễ.');
      this.handleFatal();
      return;
    }

    this.latencies.push(message.latencyMs);
    if (this.latencies.length > LATENCY_WINDOW) this.latencies.shift();
    if (message.latencyMs > POSE_COMPUTE_BUDGET_MS) {
      this.overBudgetFrames += 1;
      // Back off in proportion to the overrun, so a CPU that needs 400ms gets a
      // rest of 800ms rather than five seconds. A fixed five seconds let every
      // verdict expire before the next one, and posture flickered between pose
      // and box on an ordinary office PC. A badly overloaded CPU still waits
      // the full five seconds.
      // Action features need four samples inside 3 s. The posture-only rest
      // (2x latency) makes a 400 ms CPU run take >1.2 s between captures, so
      // the action model can never score. Keep a proportional rest for CPU
      // relief, but use a shorter one while action sampling is requested.
      const restFactor = this.actionShadow ? 0.5 : 2;
      this.nextAllowedAtMs = this.nowMs() + Math.min(POSE_OVER_BUDGET_BACKOFF_MS, restFactor * message.latencyMs);
    }

    const hands = new Map<number, HandPoint[][]>();
    const skeletons: { trackId: number; skeleton: ActionSkeleton | null }[] = [];
    const pairs: PoseComparisonPair[] = pending.targets.map((target, index) => {
      if (!message.found[index]) {
        if (target.trackId !== null) skeletons.push({ trackId: target.trackId, skeleton: null });
        return { trackId: target.trackId, heuristic: target.heuristic, box: target.box,
          pose: { posture: 'unknown' as const, reason: 'no-pose-found' as const, kneeDrop: null } };
      }
      const landmarks: PoseLandmark[] = [];
      for (let j = 0; j < POSE_LANDMARK_COUNT; j += 1) {
        const at = index * perPose + j * POSE_LANDMARK_STRIDE;
        landmarks.push({ x: message.landmarks[at], y: message.landmarks[at + 1], visibility: message.landmarks[at + 2] });
      }
      if (target.trackId !== null) {
        hands.set(target.trackId, handPoints(landmarks));
        skeletons.push({ trackId: target.trackId,
          skeleton: landmarks.map((joint) => [joint.x, joint.y, joint.visibility] as const) });
      }
      return { trackId: target.trackId, heuristic: target.heuristic, box: target.box,
        pose: classifyPosePosture(landmarks, pending.frame, target.box) };
    });
    this.tally = addTallies(this.tally, tallyPoseShadow(pairs));
    this.trackComparisons = addTrackComparisons(this.trackComparisons, pairs, message.latencyMs);
    this.rememberVerdicts(pairs, pending.captureTime);
    this.rememberHands(pending.targets, hands, pending.captureTime);
    for (const item of skeletons) {
      this.skeletons.delete(item.trackId);
      if (item.skeleton) this.skeletons.set(item.trackId, { skeleton: item.skeleton, observedAt: pending.captureTime });
    }
    for (const [trackId, sample] of this.skeletons) {
      if (pending.captureTime - sample.observedAt > POSE_HANDS_MAX_AGE_MS || this.skeletons.size > MAX_TRACK_VERDICTS) this.skeletons.delete(trackId);
    }
    this.actionShadow?.observe(pending.captureTime, skeletons);
  };

  private rememberHands(targets: readonly PoseTarget[], hands: ReadonlyMap<number, HandPoint[][]>, observedAt: number) {
    for (const target of targets) {
      if (target.trackId === null) continue;
      this.hands.delete(target.trackId);
      // A crop where no pose was found says nothing about where the hands are.
      const points = hands.get(target.trackId);
      if (points) this.hands.set(target.trackId, { points, observedAt });
    }
    for (const [trackId, sample] of this.hands) {
      if (observedAt - sample.observedAt > POSE_HANDS_MAX_AGE_MS || this.hands.size > MAX_TRACK_VERDICTS) {
        this.hands.delete(trackId);
      }
    }
  }

  /** This person's whole skeleton (frame pixels) from a recent pose run, or null. */
  skeletonFor(trackId: number, nowMs: number): ActionSkeleton | null {
    const sample = this.skeletons.get(trackId);
    if (!sample) return null;
    const age = nowMs - sample.observedAt;
    return age >= 0 && age <= POSE_HANDS_MAX_AGE_MS ? sample.skeleton : null;
  }

  /** Where this person's visible hands were in a recent pose run, or null. */
  handsFor(trackId: number, nowMs: number): HandPoint[][] | null {
    const sample = this.hands.get(trackId);
    if (!sample) return null;
    const age = nowMs - sample.observedAt;
    return age >= 0 && age <= POSE_HANDS_MAX_AGE_MS ? sample.points : null;
  }

  private rememberVerdicts(pairs: readonly PoseComparisonPair[], observedAt: number) {
    for (const pair of pairs) {
      if (pair.trackId === null) continue;
      // Re-insert so iteration order is oldest first for the bound below.
      this.verdicts.delete(pair.trackId);
      this.verdicts.set(pair.trackId, { verdict: pair.pose, observedAt, box: pair.box });
    }
    for (const [trackId, sample] of this.verdicts) {
      const expired = observedAt - sample.observedAt > POSE_VERDICT_MAX_AGE_MS;
      if (expired || this.verdicts.size > MAX_TRACK_VERDICTS) this.verdicts.delete(trackId);
    }
  }

  /** The newest verdict about this person if it is still fresh at `nowMs`,
   * otherwise null — and null means the box heuristic decides. */
  verdictFor(trackId: number, nowMs: number): TrackPoseVerdict | null {
    const sample = this.verdicts.get(trackId);
    return sample && freshPoseVerdict(sample, nowMs) ? sample : null;
  }

  private onWorkerError = (event: ErrorEvent) => {
    this.recordError(event.message || 'Worker pose lỗi.');
    this.handleFatal();
  };

  private handleFatal() {
    this.inFlight = false;
    this.pending = null;
    this.teardownWorker();
    const failedAtMs = this.nowMs();
    const decision = planKnifeRestart({
      restarts: this.restarts,
      nowMs: failedAtMs,
      lastFailureAtMs: this.lastFailureAtMs,
    });
    this.lastFailureAtMs = failedAtMs;
    if (decision === 'give-up') {
      this.status = 'failed';
      return;
    }
    if (decision === 'cooldown') {
      this.status = 'loading';
      this.retryAtMs = failedAtMs + KNIFE_RESTART_COOLDOWN_MS;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.retryAtMs = 0;
        if (this.status !== 'loading') return;
        this.restarts += 1;
        this.start();
      }, KNIFE_RESTART_COOLDOWN_MS);
      return;
    }
    this.restarts += 1;
    this.status = 'loading';
    this.start();
  }

  private teardownWorker() {
    this.clearWatchdog();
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
    if (this.nowMs() < this.nextAllowedAtMs) return;
    const decision = planKnifeFrame({
      status: this.status,
      inFlight: this.inFlight,
      nowMs: this.nowMs(),
      lastSentAtMs: this.lastSentAtMs,
      minIntervalMs: this.minIntervalMs,
    });
    if (decision !== 'send') return;

    this.inFlight = true;
    this.lastSentAtMs = this.nowMs();
    this.invalidated = false;
    this.pending = {
      generation: frame.generation,
      frameId: frame.frameId,
      captureTime: frame.captureTime,
      frame: { width: frame.width, height: frame.height },
      targets,
    };
    this.armWatchdog(POSE_FRAME_TIMEOUT_MS, 'Xử lý khung pose quá thời gian.');
    void createImageBitmap(source)
      .then((bitmap) => {
        if (!this.worker || this.invalidated || frame.generation !== this.currentGeneration()
          || this.pending?.frameId !== frame.frameId) {
          bitmap.close();
          if (this.pending?.frameId === frame.frameId) {
            this.clearWatchdog();
            this.inFlight = false;
            this.pending = null;
          }
          return;
        }
        try {
          this.post({
            type: 'frame',
            generation: frame.generation,
            frameId: frame.frameId,
            captureTime: frame.captureTime,
            bitmap,
            crops: targets.map((target) => target.crop),
          }, [bitmap]);
        } catch (reason) {
          bitmap.close();
          throw reason;
        }
      })
      .catch((reason) => {
        if (this.pending?.frameId !== frame.frameId) return;
        this.clearWatchdog();
        this.inFlight = false;
        this.pending = null;
        this.recordError(reason);
      });
  }

  /** A camera gap invalidates identities; discard the pending comparison and counts. */
  resetObservations(): void {
    this.invalidated = true;
    this.tally = EMPTY_TALLY;
    this.trackComparisons.clear();
    // Track ids are about to be reissued; a verdict about the old #3 must not
    // decide the posture of the next person to be called #3.
    this.verdicts.clear();
    this.hands.clear();
    this.skeletons.clear();
    this.latencies = [];
    this.actionShadow?.resetTracks();
  }

  /** In-memory diagnostics only; a track ID is valid only until the next reset. */
  comparisonsByTrack(): readonly PoseTrackComparison[] {
    return [...this.trackComparisons.values()];
  }

  describe(): string {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const p50 = sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]) : null;
    return describePoseShadow({ status: this.status, tally: this.tally, p50LatencyMs: p50,
      lastError: this.lastError, tracks: this.comparisonsByTrack(),
      retryInMs: this.retryTimer ? Math.max(0, this.retryAtMs - this.nowMs()) : null,
      timeouts: this.timeouts, errors: this.errors, staleResults: this.staleResults,
      overBudgetFrames: this.overBudgetFrames });
  }

  stop(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAtMs = 0;
    this.teardownWorker();
    this.status = 'unavailable';
    this.inFlight = false;
    this.pending = null;
    this.lastSentAtMs = 0;
    this.verdicts.clear();
    this.hands.clear();
  }
}
