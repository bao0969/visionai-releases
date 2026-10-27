'use client';

/**
 * Turn an exception from the frame loop into something an operator can act on.
 *
 * The loop used to put `reason.message` straight into the error banner. On a
 * real Imou stream that produced this, verbatim, on the surveillance screen:
 *
 *   failed to call OrtRun(). ERROR_CODE: 1, ERROR_MESSAGE:
 *   /mnt/azure_nvme_temp/_work/1/s/onnxruntime/core/providers/webgpu/
 *   buffer_manager.cc:553 ... Buffer was unmapped before mapping was resolved.
 *
 * That tells the person watching nothing they can use, and it publishes the
 * build layout of a dependency into the browser. The repository already holds
 * this line elsewhere — `app/api/imou/live/route.ts` refuses to echo vendor
 * exception text for the same reason — and this is the client-side half.
 *
 * The rule is about shape, not about a list of vendors: a message written for
 * an operator is one short sentence in the application's own voice. Anything
 * carrying a file path, a source line, a stack frame or an error code was
 * written for a developer, and belongs in the console, which is where the
 * caller still logs the original.
 */

/** Long enough for the app's own sentences, short enough that a dump of engine
 * internals cannot pass as one. */
const MAX_OPERATOR_MESSAGE = 160;

const MACHINE_TEXT = [
  /[a-z]:[\\/]/i,      // a drive-letter path, either slash
  /\/[\w.-]+\/[\w.-]+\//, // /mnt/azure_nvme_temp/…
  /\.(cc|cpp|h|hpp|c|js|mjs|ts|tsx):\d+/i,
  /\bat\s+[\w.$]+\s*\(/, // stack frame
  /ERROR_CODE|ERR_[A-Z_]+|\bstatus ==/,
  /\b(onnxruntime|wgpu|webgpu|wasm|RuntimeError)\b/i,
];

export const GENERIC_FRAME_ERROR =
  'Không xử lý được khung hình này. Hệ thống sẽ thử lại khung tiếp theo.';

export const ENGINE_FRAME_ERROR =
  'Bộ suy luận báo lỗi trên khung hình này. Nếu lỗi lặp lại, hãy dừng rồi bật lại camera.';

/** A successful frame clears its own transient failure, never a newer stream
 * or camera error that replaced it while the frame was being processed. */
export function clearRecoveredFrameError(currentError: string, frameError: string): string {
  return currentError === frameError ? '' : currentError;
}

/** True when the text was written for a developer rather than for the person
 * watching the cameras. */
/** Every string this application shows an operator is written in Vietnamese,
 * and every one of them carries diacritics. The absence of a Vietnamese letter
 * is therefore a reliable sign the text came from a dependency rather than from
 * this UI, and it is what catches the short engine failures that carry no path,
 * no stack and no error code — such as the WebAssembly trap "memory access out
 * of bounds", which reached the production banner even after the first fix. If
 * an operator-facing message is ever written in another language it falls back
 * to the generic sentence rather than leaking, which is the safe direction. */
const VIETNAMESE_LETTER = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

export function isMachineErrorText(message: string): boolean {
  if (message.length > MAX_OPERATOR_MESSAGE) return true;
  if (message.includes('\n')) return true;
  if (!VIETNAMESE_LETTER.test(message)) return true;
  return MACHINE_TEXT.some((pattern) => pattern.test(message));
}

export function operatorFrameError(reason: unknown): string {
  const message = reason instanceof Error ? reason.message.trim() : '';
  if (!message) return GENERIC_FRAME_ERROR;
  if (!isMachineErrorText(message)) return message;
  // Distinguishing the inference engine from everything else is worth one
  // check: it is the difference between "try again" and "restart the camera".
  // The terms after the vendor names are the standard WebAssembly traps: an
  // engine that trapped will keep trapping, so the advice is to restart the
  // camera rather than to wait for the next frame.
  return /onnxruntime|ort|wgpu|webgpu|wasm|tensor|buffer|memory|out of bounds|abort|signature mismatch|unreachable|stack overflow/i.test(message)
    ? ENGINE_FRAME_ERROR
    : GENERIC_FRAME_ERROR;
}

/**
 * The general form: show the thrown message when it was written for an
 * operator, and the caller's own sentence when it was not.
 *
 * Every `catch` in this UI already carries a fallback for the case where the
 * thrown value is not an Error. The same fallback is the right answer for a
 * thrown value that *is* an Error but whose message came from a dependency —
 * a DOMException, a `Failed to fetch`, an FFmpeg line — and that case was the
 * one going straight to the screen.
 */
export function operatorMessage(reason: unknown, fallback: string): string {
  const message = reason instanceof Error ? reason.message.trim() : '';
  if (!message || isMachineErrorText(message)) return fallback;
  return message;
}
