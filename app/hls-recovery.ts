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
 */
export function isStreamStalled(frozenForMs: number, paused = false): boolean {
  if (paused) return false;
  return Number.isFinite(frozenForMs) && frozenForMs >= STREAM_STALL_RECOVERY_MS;
}

/**
 * How long an Imou playlist URL actually stays usable, and when to replace it.
 *
 * `PROJECT_STATUS.md` recorded a proxied media URL going stale "four and a half
 * minutes later". That was a segment URL. The URL the player polls every few
 * seconds — the m3u8 playlist — dies far sooner. Measured on production by
 * tagging every `/api/imou/media` request with its ticket and recording the
 * first success and first failure of each:
 *
 *   ticket DW5VdrCeC   ok 18.2s → 67.0s   first 502 at 68.9s   lifetime 50.7s
 *   ticket 6G_CqPBb2   ok 79.8s → 126.6s  first 502 at 127.3s  lifetime 47.5s
 *
 * Both playlists served 34–35 requests and then failed within a second of each
 * other's age. The 502s arrive in bursts ~58s apart, which is that lifetime plus
 * the time the player spends retrying a URL that is already dead.
 *
 * That retrying is the outage the operator sees. The stream does not "cut out"
 * randomly: every ~50 seconds the playlist expires, hls.js retries it six-odd
 * times over about eight seconds, and only then does the failure escalate to
 * asking `/api/imou/live` for a replacement. Fetching the replacement *before*
 * the expiry removes the outage without adding traffic — one `/api/imou/live`
 * call per cycle either way, just early instead of late.
 *
 * 35s against a measured floor of 47.5s leaves roughly twelve seconds of
 * headroom, which absorbs a slow round trip and some variation in Imou's own
 * schedule without ever letting the player meet a dead playlist. It is a floor
 * observed twice, not a documented contract, so the 502 recovery above stays
 * exactly as it is: this makes the common case seamless, it does not replace
 * the handling for when the assumption is wrong.
 */
export const IMOU_SOURCE_REFRESH_MS = 35_000;

/** The shortest playlist lifetime measured, kept next to the refresh interval so
 * a future change to one is made against the number that justifies it. */
export const IMOU_SOURCE_MEASURED_LIFETIME_MS = 47_500;

/** A proactive refresh must never run on top of an in-flight recovery, and must
 * never run for a stream nobody is watching: the point is to avoid an outage,
 * and a second source swap during one would cause the thing it prevents. */
export function shouldRefreshImouSource(input: {
  running: boolean;
  recoveryPending: boolean;
  refreshInFlight: boolean;
}): boolean {
  return input.running && !input.recoveryPending && !input.refreshInFlight;
}
