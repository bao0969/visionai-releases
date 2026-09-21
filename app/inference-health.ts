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

/** What a failed `startCamera()` means for the person watching.
 *
 * A start that throws *after* the engine was already rebuilt is not a camera
 * problem, and telling the operator to check permissions and the network sends
 * them after something that is not broken. Measured on production: the rebuild
 * dropped WebGPU as designed, and the CPU run's very first probe threw
 *
 *   RuntimeError: memory access out of bounds
 *       at ... at probe (...)
 *
 * before a single frame was scored. The corrupt WebAssembly heap belongs to the
 * page, not to the session, so building a new session on the same page inherits
 * it. Only a fresh document gets a fresh heap — which is the one thing the
 * message has to ask for, because it is the only thing that works.
 */
export type StartFailureReport = Readonly<{ headline: string; detail: string }>;

export function describeStartFailure(rebuilt: boolean): StartFailureReport {
  if (rebuilt) {
    return {
      headline: 'Bộ suy luận không hoạt động',
      detail: 'Đã chuyển sang CPU nhưng vẫn không tải được model. Hãy tải lại trang:'
        + ' vùng nhớ WebAssembly của trang này đã hỏng, chỉ một trang mới mới cấp lại được.',
    };
  }
  return {
    headline: 'Không thể khởi động',
    detail: 'Kiểm tra quyền camera và kết nối mạng rồi thử lại.',
  };
}

/** Whether the knife detector may be loaded into the runtime that is running.
 *
 * Measured on production, Intel gen-12lp (Iris Xe), with Chrome DevTools driving
 * the deployed dashboard. Two runs, identical except that the second never
 * fetched the knife model:
 *
 *   with knife     t=24.0  ModelSessionError: model dao … getBindGroupLayout
 *                  t=24.1  RuntimeError: memory access out of bounds   (cascade)
 *                  t=31.8  inference timeout
 *                  t=40.0  engine stopped, 0 models, monitoring over
 *
 *   without knife  t=45    khung mới 94/chấm 94, suy luận p95 117ms
 *                  t=60    khung mới 168/chấm 168, zero errors
 *                          posture confirmed: "tư thế 100% nhất quán", 5/5 votes
 *
 * So the fault is not a generic WASM bug and not a lifecycle race: it is this
 * model's graph on the WebGPU execution provider. Its session *creates*
 * successfully and then corrupts the shared runtime on the first run, which
 * takes every other model down with it — the heap belongs to the page.
 *
 * The same model on the WASM provider is healthy: created in 38ms, ran in 534ms,
 * steady 501/572/510/639ms, output [1,5,5376]. But WASM only runs off the main
 * thread when ORT's proxy worker is on, and the proxy worker is off exactly when
 * WebGPU is on (`loadOrt` sets `wasm.proxy = !preferWebGpu`, and the flag is
 * fixed once ORT initialises). Loading knife onto the main thread beside a
 * WebGPU runtime would put a ~550ms block in front of hls.js's media appends
 * roughly once a second — the starvation this file's sibling comments already
 * record.
 *
 * So knife loads on the proxy/CPU runtime, where it works and runs off-thread,
 * and is declared unavailable on a WebGPU runtime rather than gambling the whole
 * detection pipeline on an optional secondary detector. Unavailable is not
 * "an toàn": lib/ai/behavior-capabilities.ts keeps the behaviour fail-closed.
 */
export function knifeModelLoadable(preferWebGpu: boolean): boolean {
  return !preferWebGpu;
}

/** Why it was skipped, in the operator's words. */
export const KNIFE_WEBGPU_SKIP_LABEL = 'model dao (không chạy được trên GPU này)';
