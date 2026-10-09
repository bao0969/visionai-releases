/**
 * When to hand the knife worker a frame, when to believe what it sends back,
 * and when to stop trying.
 *
 * Kept free of workers, ORT and the DOM so every rule here is testable without
 * a browser. The wiring in app/page.tsx does nothing this file has not decided.
 */

export type KnifeWorkerStatus =
  /** Never started: this runtime does not run it, or the operator is not live. */
  | 'unavailable'
  /** Worker spawned, model still loading or verifying. */
  | 'loading'
  /** Loaded and answering. */
  | 'ready'
  /** Gave up after repeated failures. Core detection is unaffected. */
  | 'failed';

/** The detector takes ~500-600ms on WASM, so asking more than about twice a
 * second only builds a queue. Measured on production: 501/572/510/639ms. */
export const KNIFE_MIN_INTERVAL_MS = 700;

/** A knife box is evidence about the frame it was found in. Past this age it
 * describes a scene the camera has moved on from, and pairing it with the
 * people in the current frame would invent an observation nobody made. The
 * existing knife path already expires spatial detections at 1,500ms; this keeps
 * the worker to the same rule. */
export const KNIFE_RESULT_MAX_AGE_MS = 1_500;

/** WASM threads for the knife model. Threads need SharedArrayBuffer, so a page
 * that is not cross-origin isolated stays on one. Isolated, a machine with at
 * least 8 logical cores gets KNIFE_THREADS: the main runtime, the pose worker
 * and the video decoder share the same cores, and a smaller machine keeps one. */
export const KNIFE_THREADS = 2;
export function knifeWorkerThreads(isolated: boolean, logicalCores: number | undefined): number {
  return isolated && (logicalCores ?? 0) >= 8 ? KNIFE_THREADS : 1;
}

/** Two restarts, then stop. A worker that dies three times is not going to work
 * this session, and a restart loop would spend the machine on a detector the
 * system is designed to run without. */
export const KNIFE_MAX_RESTARTS = 2;

/** Long enough that a crash loop cannot spin, short enough that a one-off
 * failure does not cost the whole shift. */
export const KNIFE_RESTART_COOLDOWN_MS = 30_000;

export type KnifeSendDecision =
  | 'send'
  /** A run is still out. Dropping is the point: the newest frame wins, and a
   * queue would hand back answers about frames the camera has passed. */
  | 'busy'
  | 'too-soon'
  | 'not-ready';

export function planKnifeFrame(input: Readonly<{
  status: KnifeWorkerStatus;
  inFlight: boolean;
  nowMs: number;
  lastSentAtMs: number;
  minIntervalMs?: number;
}>): KnifeSendDecision {
  if (input.status !== 'ready') return 'not-ready';
  if (input.inFlight) return 'busy';
  const interval = input.minIntervalMs ?? KNIFE_MIN_INTERVAL_MS;
  if (input.lastSentAtMs > 0 && input.nowMs - input.lastSentAtMs < interval) return 'too-soon';
  return 'send';
}

export type KnifeResultVerdict =
  | 'accept'
  /** From a previous camera run. The frame it describes is gone. */
  | 'stale-generation'
  /** Older than KNIFE_RESULT_MAX_AGE_MS. */
  | 'stale-frame';

export function judgeKnifeResult(input: Readonly<{
  resultGeneration: number;
  currentGeneration: number;
  resultCaptureTimeMs: number;
  nowMs: number;
  maxAgeMs?: number;
}>): KnifeResultVerdict {
  if (input.resultGeneration !== input.currentGeneration) return 'stale-generation';
  const maxAge = input.maxAgeMs ?? KNIFE_RESULT_MAX_AGE_MS;
  const age = input.nowMs - input.resultCaptureTimeMs;
  // A result from the future is a clock that moved, not a fresh answer.
  if (age < 0 || age > maxAge) return 'stale-frame';
  return 'accept';
}

export type KnifeRestartDecision = 'restart' | 'cooldown' | 'give-up';

export function planKnifeRestart(input: Readonly<{
  restarts: number;
  nowMs: number;
  lastFailureAtMs: number;
  maxRestarts?: number;
  cooldownMs?: number;
}>): KnifeRestartDecision {
  const max = input.maxRestarts ?? KNIFE_MAX_RESTARTS;
  if (input.restarts >= max) return 'give-up';
  const cooldown = input.cooldownMs ?? KNIFE_RESTART_COOLDOWN_MS;
  if (input.lastFailureAtMs > 0 && input.nowMs - input.lastFailureAtMs < cooldown) return 'cooldown';
  return 'restart';
}

/** What the operator is told about the knife row.
 *
 * "Không phát hiện" is a measurement, and only a detector that actually ran and
 * found nothing has made one. Every other state has to say so, or the dashboard
 * reports an all-clear from a detector that never looked — which for a danger
 * behaviour is the one mistake that must never be made.
 */
export function describeKnifeState(input: Readonly<{
  status: KnifeWorkerStatus;
  /** A result that passed judgeKnifeResult() is backing this frame. */
  hasFreshResult: boolean;
  /** Detections in that fresh result, from the shared decoder. */
  detectionDetail: string;
}>): string {
  if (input.status === 'unavailable') return 'Không khả dụng · không đánh giá được trên máy này';
  if (input.status === 'failed') return 'Không khả dụng · bộ dò dao lỗi';
  if (input.status === 'loading') return 'Đang tải bộ dò dao…';
  if (!input.hasFreshResult) return 'Chưa quét · chưa có kết quả cho khung hình này';
  return input.detectionDetail;
}
