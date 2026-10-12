'use client';

/**
 * What to do when the Imou HLS stream fails after it has started playing.
 *
 * Before this existed, the answer was nothing. The fatal-error listener was
 * registered inside the promise that waits for MANIFEST_PARSED, so once that
 * promise settled every later `reject()` went nowhere: the player stopped, the
 * frame clock reported "đứng hình", and the camera stayed blind until a person
 * noticed and pressed the button. For a system that is supposed to watch a
 * shift, that is the difference between a stream hiccup and an outage nobody
 * was told about.
 *
 * Two kinds of failure need two different cures, which is why this is a
 * decision rather than a single retry:
 *
 *   - a media error is a decode/buffer problem inside the player, and hls.js
 *     can often rebuild its buffers in place;
 *   - a network error may be a transient segment failure, which reloading the
 *     current source fixes — or a dead source URL, which it cannot. The Imou
 *     media ticket embedded in that URL expires (TICKET_TTL_MS, 5 minutes in
 *     lib/media-ticket.ts), and no amount of retrying an expired ticket will
 *     produce video. That case needs a new URL from /api/imou/live, so the
 *     plan escalates to `reload-source` instead of retrying the same one.
 *
 * Attempts are bounded and the delay backs off, because a camera that cannot
 * come back must end up saying so to the operator rather than hammering the
 * vendor's cloud in a loop that looks like monitoring.
 */

export type HlsFatalKind = 'network' | 'media' | 'other';

export type HlsRecoveryAction =
  /** Ask the player to resume loading the source it already has. */
  | 'restart-load'
  /** Let the player rebuild its buffers in place. */
  | 'recover-media'
  /** Fetch a fresh signed URL and hand it to the player. */
  | 'reload-source'
  /** Out of attempts: stop and tell the operator monitoring has stopped. */
  | 'give-up';

export type HlsRecoveryPlan = Readonly<{
  action: HlsRecoveryAction;
  /** How long to wait before acting, in milliseconds. */
  delayMs: number;
}>;

/** Six attempts at roughly 1s, 2s, 4s, 8s, 8s, 8s covers about half a minute of
 * vendor-side trouble without pretending a dead stream is a live one. */
export const MAX_HLS_RECOVERY_ATTEMPTS = 6;

const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000];

export function hlsRecoveryDelay(attempt: number): number {
  if (attempt < 1) return BACKOFF_MS[0];
  return BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length) - 1];
}

/**
 * @param kind which sort of fatal error the player reported
 * @param attempt 1 for the first recovery of this run, incrementing after that
 */
export function planHlsRecovery(kind: HlsFatalKind, attempt: number): HlsRecoveryPlan {
  if (attempt > MAX_HLS_RECOVERY_ATTEMPTS) return { action: 'give-up', delayMs: 0 };
  const delayMs = hlsRecoveryDelay(attempt);
  if (kind === 'media') {
    // Two in-place rebuilds, then stop trusting the buffer and take a new URL.
    return { action: attempt <= 2 ? 'recover-media' : 'reload-source', delayMs };
  }
  if (kind === 'network') {
    // One cheap retry for a single bad segment; after that assume the URL
    // itself is the problem, which is what an expired ticket looks like.
    return { action: attempt === 1 ? 'restart-load' : 'reload-source', delayMs };
  }
  return { action: 'give-up', delayMs: 0 };
}

/** hls.js reports its error types as strings; anything unrecognised is treated
 * as unrecoverable rather than guessed at. */
export function hlsFatalKind(type: unknown): HlsFatalKind {
  if (typeof type !== 'string') return 'other';
  if (type.toUpperCase().includes('NETWORK')) return 'network';
  if (type.toUpperCase().includes('MEDIA')) return 'media';
  return 'other';
}


/**
 * A stream can die without the player ever calling it an error.
 *
 * That is the case this threshold exists for, and it was watched happening: the
 * Imou feed stopped producing frames, the frame clock reported "đứng hình" for
 * over three minutes, and hls.js raised nothing fatal — so the reconnection
 * above was never asked to run and the camera stayed blind. A fatal error is
 * one way a stream dies; silence is the other, and only the frame clock sees
 * it.
 *
 * Twelve seconds is deliberately well above ordinary jitter. The live-edge
 * watchdog already tolerates six seconds of drift, and Imou's own relay
 * segments run long, so anything shorter would tear down streams that were
 * about to recover on their own.
 */
export const STREAM_STALL_RECOVERY_MS = 12_000;

/** Several short stalls can keep dodging the 12-second continuous-stall guard.
 * One isolated pause is ordinary relay jitter; a burst means the current HLS
 * source is not delivering dependable frames. Refresh once, then give the new
 * source time to settle before considering another early refresh. */
export type HlsStallBurstState = Readonly<{
  recentStalls: readonly number[];
  sourceLoadedAt: number;
}>;

const SHORT_STALL_WINDOW_MS = 60_000;
const SHORT_STALL_COUNT = 3;
const SHORT_STALL_REFRESH_COOLDOWN_MS = 120_000;

export function createHlsStallBurstState(sourceLoadedAt: number): HlsStallBurstState {
  return { recentStalls: [], sourceLoadedAt };
}

export function recordHlsShortStall(
  previous: HlsStallBurstState,
  now: number,
): { state: HlsStallBurstState; refreshSource: boolean } {
  if (!Number.isFinite(now) || now < previous.sourceLoadedAt) {
    return { state: previous, refreshSource: false };
  }
  const recentStalls = previous.recentStalls
    .filter((at) => now - at < SHORT_STALL_WINDOW_MS)
    .concat(now);
  if (recentStalls.length >= SHORT_STALL_COUNT
      && now - previous.sourceLoadedAt >= SHORT_STALL_REFRESH_COOLDOWN_MS) {
    return { state: createHlsStallBurstState(now), refreshSource: true };
  }
  return { state: { ...previous, recentStalls }, refreshSource: false };
}

/**
 * A paused video is not a dead stream, and this distinction is load-bearing.
 *
 * Browsers pause video-only media in a background tab to save power — Chrome
 * says so in as many words — and a paused element stops advancing media time,
 * which is indistinguishable from a frozen stream if you only look at the
 * clock. Without this guard a dashboard left in a background tab would
 * reconnect on a timer, spend its six attempts on a stream that was never
 * broken, and then stop the camera on the operator's behalf while they were
 * looking at something else. Playback resuming is the app's own resume
 * listener's job, not this one's.
 *
 * @param frozenForMs how long media has been stuck, from FrameSample
 * @param paused the video element's own paused flag
 * @param visible whether the document is visible. Chromium may suspend an MSE
 * video in a hidden tab without setting the element's paused flag.
 */
export function isStreamStalled(frozenForMs: number, paused = false, visible = true): boolean {
  if (paused || !visible) return false;
  return Number.isFinite(frozenForMs) && frozenForMs >= STREAM_STALL_RECOVERY_MS;
}

/** The answer from /api/imou/live, reduced to what the player loop acts on.
 *
 * A 503 naming the camera means the camera itself is off power, off Wi-Fi or
 * asleep. On 2026-10-08 the ticket refresh treated that like any failed fetch
 * and asked again every 15 seconds — about 5,700 calls a day against the
 * vendor's API — while the banner never said why there was no video. */
export type ImouLiveAnswer =
  | Readonly<{ kind: 'ok'; hlsUrl: string; quality: 'hd' | 'sd' }>
  | Readonly<{ kind: 'camera-unavailable'; message: string }>
  | Readonly<{ kind: 'failed'; message: string }>;

export function readImouLiveAnswer(status: number, payload: unknown): ImouLiveAnswer {
  const body = (payload && typeof payload === 'object' ? payload : {}) as
    { hlsUrl?: unknown; error?: unknown; camera?: unknown; quality?: unknown };
  const message = typeof body.error === 'string' && body.error ? body.error : 'Không lấy được luồng Imou Cloud.';
  if (status >= 200 && status < 300 && typeof body.hlsUrl === 'string' && body.hlsUrl) {
    return { kind: 'ok', hlsUrl: body.hlsUrl, quality: body.quality === 'hd' ? 'hd' : 'sd' };
  }
  if (status === 503 && (body.camera === 'offline' || body.camera === 'dormant')) {
    return { kind: 'camera-unavailable', message };
  }
  return { kind: 'failed', message };
}

/** A failed source refresh retries quickly: the ticket expires in five minutes.
 * A camera that is off will not come back in seconds, so it is asked once a
 * minute, which still reconnects on its own when the camera returns. */
export const IMOU_SOURCE_RETRY_MS = 15_000;
export const IMOU_CAMERA_UNAVAILABLE_RETRY_MS = 60_000;

export function imouSourceRetryDelay(cameraUnavailable: boolean): number {
  return cameraUnavailable ? IMOU_CAMERA_UNAVAILABLE_RETRY_MS : IMOU_SOURCE_RETRY_MS;
}

/** Where to ask for a source: once this page has seen HD fail to decode, every
 * later request (ticket refreshes included) asks for SD. */
export function imouLiveEndpoint(forceSd: boolean): string {
  return forceSd ? '/api/imou/live?quality=sd' : '/api/imou/live';
}

/**
 * The HD (main) stream is opt-in and may be H.265, which most browsers cannot
 * decode. That shows up as a fatal media error, and the normal plan would spend
 * two in-place rebuilds and four source reloads on a codec that will never play
 * before stopping the camera. On HD, the first fatal media error drops to SD
 * instead. A network error says nothing about the codec and keeps the normal
 * plan.
 */
export function shouldFallBackToSd(quality: 'hd' | 'sd', kind: HlsFatalKind, details?: string): boolean {
  if (quality !== 'hd') return false;
  return kind === 'media' || details === 'manifestIncompatibleCodecsError';
}
