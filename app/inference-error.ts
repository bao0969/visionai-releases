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

/** True when the text was written for a developer rather than for the person
 * watching the cameras. */
export function isMachineErrorText(message: string): boolean {
  if (message.length > MAX_OPERATOR_MESSAGE) return true;
  if (message.includes('\n')) return true;
  return MACHINE_TEXT.some((pattern) => pattern.test(message));
}

export function operatorFrameError(reason: unknown): string {
  const message = reason instanceof Error ? reason.message.trim() : '';
  if (!message) return GENERIC_FRAME_ERROR;
  if (!isMachineErrorText(message)) return message;
  // Distinguishing the inference engine from everything else is worth one
  // check: it is the difference between "try again" and "restart the camera".
  return /onnxruntime|ort|wgpu|webgpu|wasm|tensor|buffer/i.test(message)
    ? ENGINE_FRAME_ERROR
    : GENERIC_FRAME_ERROR;
}
