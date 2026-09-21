'use client';

/**
 * What to do when the inference engine starts failing every frame.
 *
 * Captured from production, with a healthy Imou feed playing:
 *
 *   RuntimeError: memory access out of bounds
 *       at ort-wasm-simd-threaded.asyncify.wasm:wasm-function[5791]
 *       at Object.t [as _OrtCreateRunOptions]
 *       at tX.run
 *
 * The fault is in `_OrtCreateRunOptions`, before the model computes anything:
 * the WebAssembly heap is already corrupt by the time the run is set up. A
 * corrupt heap does not heal, so every following frame throws the same way. The
 * loop caught each one, reported it, waited 900ms and tried again — 488 console
 * errors in under two minutes, detection stuck at "Chưa quét", and a dashboard
 * that was running, drawing and alerting while scoring nothing at all.
 *
 * Retrying a dead session is the mistake. The session has to be rebuilt, and
 * rebuilt on a different backend: the corruption arrived through the WebGPU
 * path (the first failure of the run was "Buffer was unmapped before mapping
 * was resolved", a WebGPU buffer download), so putting the same backend back is
 * asking for the same fault.
 *
 * Kept as a pure decision so the policy is testable without a GPU.
 */

/** Three consecutive failures, not one. A single frame can fail for reasons
 * that pass — a lost animation frame, a canvas that was not ready — and tearing
 * the whole session down for one of those would cost more than it saves. Three
 * in a row is a broken engine, not bad luck. */
export const INFERENCE_FAILURES_BEFORE_REBUILD = 3;

export type InferenceRecovery =
  /** Keep going: this is within the noise a running system produces. */
  | 'retry'
  /** Tear the sessions down and load them again without WebGPU. */
  | 'rebuild-without-webgpu'
  /** Already rebuilt once and still failing: stop claiming to watch. */
  | 'give-up';

/**
 * @param consecutiveFailures how many frames in a row have thrown
 * @param rebuilt whether the sessions have already been rebuilt this run
 */
export function planInferenceRecovery(
  consecutiveFailures: number,
  rebuilt: boolean,
): InferenceRecovery {
  if (consecutiveFailures < INFERENCE_FAILURES_BEFORE_REBUILD) return 'retry';
  // A rebuild that did not help means the fault is not the backend, and a
  // second teardown would only produce a slower loop that still sees nothing.
  return rebuilt ? 'give-up' : 'rebuild-without-webgpu';
}
