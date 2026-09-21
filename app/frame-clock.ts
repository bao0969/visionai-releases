/**
 * Decide whether the pixels about to be scored are a *new video frame*.
 *
 * The detection loop used to treat "an inference cycle started" as "a frame
 * arrived", and `video.readyState >= 2` as "the stream is alive". Neither is
 * true. A camera that stops sending data leaves the last decoded frame in place
 * with `readyState` still at 2 or higher, so the loop kept re-scoring one frozen
 * image — and because every temporal rule counted cycles, that single frame
 * accumulated evidence until phone-hold, knife-hold, crowd and intrusion all
 * confirmed from a picture that had not changed in minutes.
 *
 * Freshness is therefore derived from media progress: `video.currentTime` (or
 * `requestVideoFrameCallback`'s `mediaTime`/`presentedFrames`, which are exact),
 * never from the wall clock and never from "nothing in the picture moved". A
 * static scene in front of a working camera still produces new frames, and must
 * keep being scored; a frozen stream produces none, and must not.
 */

export type FrameReading = Readonly<{
  /** `video.readyState`. Below HAVE_CURRENT_DATA there are no pixels at all. */
  readyState: number;
  /** `video.currentTime`, or rVFC's `mediaTime` when available. */
  mediaTime: number;
  /** Monotonic clock reading for this sample. */
  now: number;
  /** rVFC's `presentedFrames`, when the browser supplies it. Exact, so it wins
   * over the mediaTime comparison whenever it is present. */
  presentedFrames?: number;
  /** `video.seeking`. A frame captured mid-seek belongs to neither position. */
  seeking?: boolean;
}>;

export type FrameStatus =
  /** New pixels. The only status that may contribute evidence. */
  | 'fresh'
  /** Same frame as last time, still inside the tolerance for a slow stream. */
  | 'repeat'
  /** Media has not advanced for longer than the tolerance: the stream is frozen. */
  | 'stale'
  /** No decodable frame, or a seek in progress. */
  | 'unusable';

export type FrameSample = Readonly<{
  status: FrameStatus;
  /** Counts only frames reported `fresh`, so it is a count of distinct pixels
   * scored — the identity every piece of per-frame evidence is stamped with. */
  frameId: number;
  mediaTime: number;
  captureTime: number;
  /** How long media has been stuck at `mediaTime`. Zero on a fresh frame. */
  frozenForMs: number;
  /** True when this sample ends a stale/unusable stretch, so callers know the
   * temporal state they paused must be discarded rather than resumed. */
  discontinuity: boolean;
}>;

export type FrameClockState = Readonly<{
  frameId: number;
  lastMediaTime: number | null;
  lastPresentedFrames: number | null;
  /** When media was first observed at `lastMediaTime`. */
  unchangedSince: number | null;
  lastStatus: FrameStatus | null;
}>;

/** Default tolerance before a non-advancing stream is called frozen. Generous
 * enough for a 1 fps sub-stream and for a camera whose keyframe interval makes
 * fMP4 fragments arrive in bursts, short enough that a dead feed is noticed
 * before any confirmation window (shortest is 800ms) can complete. */
export const DEFAULT_STALE_AFTER_MS = 700;
/** Media time can wobble by a frame duration without actually going backwards. */
const MEDIA_TIME_EPSILON_S = 1e-4;

export function createFrameClock(): FrameClockState {
  return {
    frameId: 0,
    lastMediaTime: null,
    lastPresentedFrames: null,
    unchangedSince: null,
    lastStatus: null,
  };
}

export function sampleFrameClock(
  previous: FrameClockState,
  reading: FrameReading,
  staleAfterMs: number = DEFAULT_STALE_AFTER_MS,
): { state: FrameClockState; sample: FrameSample } {
  const wasInterrupted = previous.lastStatus === 'stale' || previous.lastStatus === 'unusable';

  if (reading.readyState < 2 || reading.seeking || !Number.isFinite(reading.mediaTime)) {
    return {
      state: {
        frameId: previous.frameId,
        lastMediaTime: null,
        lastPresentedFrames: null,
        unchangedSince: null,
        lastStatus: 'unusable',
      },
      sample: {
        status: 'unusable',
        frameId: previous.frameId,
        mediaTime: reading.mediaTime,
        captureTime: reading.now,
        frozenForMs: 0,
        discontinuity: previous.lastStatus !== null && previous.lastStatus !== 'unusable',
      },
    };
  }

  const advanced = framesAdvanced(previous, reading);
  if (advanced) {
    const frameId = previous.frameId + 1;
    return {
      state: {
        frameId,
        lastMediaTime: reading.mediaTime,
        lastPresentedFrames: reading.presentedFrames ?? null,
        unchangedSince: reading.now,
        lastStatus: 'fresh',
      },
      sample: {
        status: 'fresh',
        frameId,
        mediaTime: reading.mediaTime,
        captureTime: reading.now,
        frozenForMs: 0,
        // A jump backwards in media time (a seek that completed, a reconnect
        // that restarted the timeline) is new pixels, but the temporal evidence
        // built on the old timeline does not apply to them.
        discontinuity: wasInterrupted || wentBackwards(previous, reading),
      },
    };
  }

  const unchangedSince = previous.unchangedSince ?? reading.now;
  const frozenForMs = reading.now - unchangedSince;
  const status: FrameStatus = frozenForMs > staleAfterMs ? 'stale' : 'repeat';
  return {
    state: {
      frameId: previous.frameId,
      lastMediaTime: reading.mediaTime,
      lastPresentedFrames: reading.presentedFrames ?? previous.lastPresentedFrames,
      unchangedSince,
      lastStatus: status,
    },
    sample: {
      status,
      frameId: previous.frameId,
      mediaTime: reading.mediaTime,
      captureTime: reading.now,
      frozenForMs,
      discontinuity: false,
    },
  };
}

function framesAdvanced(previous: FrameClockState, reading: FrameReading) {
  if (previous.lastMediaTime === null) return true;
  // `presentedFrames` proves a new frame when the media clock cannot: a camera
  // with quantised timestamps reports the same mediaTime for two real frames.
  // It only ever *adds* evidence of progress. It cannot deny it: the counter
  // advances when the compositor paints, so it also stops in a hidden tab, a
  // minimised window or an off-screen player — none of which stop the stream.
  // Letting a stalled counter outvote an advancing media clock is what made a
  // healthy feed look frozen, killing detection and forcing needless reconnects.
  if (
    reading.presentedFrames !== undefined
    && previous.lastPresentedFrames !== null
    && reading.presentedFrames !== previous.lastPresentedFrames
  ) {
    return true;
  }
  return Math.abs(reading.mediaTime - previous.lastMediaTime) > MEDIA_TIME_EPSILON_S;
}

function wentBackwards(previous: FrameClockState, reading: FrameReading) {
  if (previous.lastMediaTime === null) return true;
  return reading.mediaTime < previous.lastMediaTime - MEDIA_TIME_EPSILON_S;
}

/** A frame whose pixels may contribute to temporal evidence. */
export function contributesEvidence(sample: FrameSample) {
  return sample.status === 'fresh';
}

export function frameStatusMessage(sample: FrameSample) {
  if (sample.status === 'fresh') return 'Khung hình mới';
  if (sample.status === 'repeat') return 'Chưa có khung hình mới';
  if (sample.status === 'stale') {
    return `Luồng camera đứng hình ${(sample.frozenForMs / 1000).toFixed(1)} giây`;
  }
  return 'Không có khung hình giải mã được';
}
