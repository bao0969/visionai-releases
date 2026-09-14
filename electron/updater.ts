/**
 * Whether this run should look for an update, and how often.
 *
 * Kept apart from the Electron and electron-updater plumbing on purpose: the
 * decisions here are the ones with consequences, and they are the ones that
 * cannot be checked by running the packaged app once. Whether a download
 * succeeds is electron-updater's problem; whether a machine on a factory floor
 * should be reaching the internet at all is ours.
 *
 * No relative imports: this module is loaded directly by `node --test` as well
 * as compiled into dist/, so it has to resolve both with and without a `.ts`
 * specifier. See the note in electron/tsconfig.json.
 */

export type UpdateEnvironment = Readonly<{
  /** False in a dev run. An unpackaged app cannot install an update, so asking
   * is a network request with nowhere to go. */
  packaged: boolean;
  platform: string;
  /** Whether the build carries a publish target. Without one electron-updater
   * throws, and the message it throws reads like a bug rather than a missing
   * setting. */
  hasPublishConfig: boolean;
  /** Operator opt-out. A camera box on an isolated network is a normal
   * deployment, not a misconfiguration, and it must be able to say so. */
  disabled: boolean;
}>;

export type UpdateDecision =
  | Readonly<{ check: true }>
  | Readonly<{ check: false; reason: string }>;

/** The only platform a release is produced for. The camera store refuses to keep
 * credentials without OS-level encryption, and the message it prints when that
 * is missing names Windows. */
export const RELEASE_PLATFORM = 'win32';

/** Updates are a background convenience, not a service. Checking hourly on a
 * machine that runs for weeks is a lot of requests to answer a question whose
 * answer changes a few times a year. */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function shouldCheckForUpdates(environment: UpdateEnvironment): UpdateDecision {
  if (environment.disabled) {
    return { check: false, reason: 'Tự động cập nhật đã được tắt bằng VISIONAI_DISABLE_UPDATES.' };
  }
  if (!environment.packaged) {
    return { check: false, reason: 'Bản chạy từ mã nguồn không cài được bản cập nhật.' };
  }
  if (environment.platform !== RELEASE_PLATFORM) {
    return { check: false, reason: `Chưa phát hành bản cài cho ${environment.platform}.` };
  }
  if (!environment.hasPublishConfig) {
    return { check: false, reason: 'Bản dựng không khai báo nơi phát hành nên không biết hỏi ở đâu.' };
  }
  return { check: true };
}

/** True when enough time has passed since the last check. `lastCheckedAt` of 0
 * means never, which always passes. */
export function updateCheckDue(
  lastCheckedAt: number,
  now: number,
  intervalMs = UPDATE_CHECK_INTERVAL_MS,
) {
  if (!Number.isFinite(lastCheckedAt) || lastCheckedAt <= 0) return true;
  // A clock that jumped backwards would otherwise park the next check in the
  // far future; treat it as due rather than never.
  if (now < lastCheckedAt) return true;
  return now - lastCheckedAt >= intervalMs;
}

/**
 * What to tell the operator about a failed check.
 *
 * Failing to reach a release server is not a fault in the camera system, and
 * saying so in the same voice as a camera failure trains people to ignore both.
 * The text is fixed, so nothing from the network layer — which quotes URLs and
 * sometimes credentials — travels with it.
 */
export function describeUpdateFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|network/i.test(message)) {
    return 'Không kết nối được máy chủ cập nhật. Ứng dụng vẫn chạy bình thường.';
  }
  if (/404|no published versions|latest\.yml/i.test(message)) {
    return 'Chưa có bản phát hành nào để so sánh. Ứng dụng vẫn chạy bình thường.';
  }
  return 'Không kiểm tra được bản cập nhật. Ứng dụng vẫn chạy bình thường.';
}
