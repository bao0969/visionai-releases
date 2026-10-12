/**
 * "Lưu ảnh gốc để gán nhãn": whether a click right now may capture, the
 * draw-and-encode itself, and the file name it saves under.
 *
 * Kept free of the DOM so it is testable with fake video/canvas/context
 * objects. The button must export the camera's own pixels,
 * video.videoWidth x video.videoHeight, at the instant the operator clicks —
 * not the scoring canvas (capped at 960px wide, app/page.tsx's
 * frameCanvasRef) and not the knife worker's conditional up-to-1920px copy
 * (knifeSourceCanvasRef): neither is guaranteed to exist, and neither is
 * guaranteed to hold the frame showing right now. The component calls
 * `captureReviewFrame` directly; it does not reimplement the draw/encode step.
 */

export type ReviewVideoState = Readonly<{
  readyState: number;
  paused: boolean;
  seeking: boolean;
  videoWidth: number;
  videoHeight: number;
}>;

export type ReviewFrameOutcome =
  | 'ready'
  /** The camera loop is not running at all. */
  | 'not-running'
  | 'no-video'
  /** Paused, seeking, or the element has not reached HAVE_CURRENT_DATA. */
  | 'not-playing'
  /** The detection loop has not scored a frame recently enough to vouch for
   * this one. A stream can read as "not paused" with a current readyState
   * while actually stalled (HLS holding the last decoded frame on screen);
   * the loop already notices that roughly every 100ms, so this reuses its
   * heartbeat instead of inventing a second staleness check. Also the
   * outcome when the loop has never scored anything yet (lastFrameAtMs is
   * null or 0 — the same falsy check the button used before this file
   * existed, kept so 1970-epoch-zero cannot read as "just scored"). */
  | 'stale'
  | 'no-dimensions';

const HAVE_CURRENT_DATA = 2;

/** How old the detection loop's last scored frame may be and still vouch for
 * a click right now. Matches the loop's own target cycle time with headroom,
 * not a separate guess. */
export const REVIEW_FRAME_MAX_AGE_MS = 1_000;

export function reviewFrameOutcome(input: Readonly<{
  running: boolean;
  video: ReviewVideoState | null;
  lastFrameAtMs: number | null;
  nowMs: number;
  maxAgeMs?: number;
}>): ReviewFrameOutcome {
  if (!input.running) return 'not-running';
  const video = input.video;
  if (!video) return 'no-video';
  if (video.paused || video.seeking || video.readyState < HAVE_CURRENT_DATA) return 'not-playing';
  // Falsy, not just null: 0 is "the loop has never scored a frame" (the same
  // check the inline implementation used), not a timestamp from 1970.
  if (!input.lastFrameAtMs) return 'stale';
  const age = input.nowMs - input.lastFrameAtMs;
  const maxAge = input.maxAgeMs ?? REVIEW_FRAME_MAX_AGE_MS;
  // A negative or non-finite age is a clock that moved, not a fresher frame
  // than claimed (same rule as judgeKnifeResult in knife-worker-policy.ts).
  if (!Number.isFinite(age) || age < 0 || age > maxAge) return 'stale';
  if (!video.videoWidth || !video.videoHeight) return 'no-dimensions';
  return 'ready';
}

/** One operator sentence per outcome that stops a capture before pixels are
 * even drawn. A draw/encode failure (CORS, a tainted canvas, an encoder that
 * refuses) is a different case the caller reports from captureReviewFrame's
 * own result, since this function never touches a canvas. */
export function describeReviewFrameOutcome(outcome: Exclude<ReviewFrameOutcome, 'ready'>): string {
  switch (outcome) {
    case 'not-running':
    case 'no-video':
    case 'not-playing':
    case 'stale':
      return 'Chưa có khung hình mới. Chờ camera có hình rồi thử lại.';
    case 'no-dimensions':
      return 'Không thể lưu ảnh gốc từ luồng camera này.';
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

/** The file name carries the capture's own pixel size, not a claim about
 * stream quality: a wide frame is not proof the Imou stream is running HD
 * (that is decided server-side by IMOU_STREAM_QUALITY, see lib/imou.ts) —
 * it only names what was actually saved. */
export function reviewFrameFileName(capturedAtMs: number, width: number, height: number): string {
  const iso = new Date(capturedAtMs).toISOString().replace(/[:.]/g, '-');
  return `camera-review-${width}x${height}-${iso}.jpg`;
}

// --- The capture itself ----------------------------------------------------

/** What `captureReviewFrame` draws from. `source` doubles as the drawImage()
 * argument, so a real <video> element satisfies this (it has these three
 * properties and many more) with no adapter. */
export type ReviewCaptureVideo = Readonly<{
  videoWidth: number;
  videoHeight: number;
  currentTime: number;
}>;

/** Method syntax on purpose: TypeScript checks method members bivariantly,
 * which is what lets a real CanvasRenderingContext2D (drawImage's first
 * parameter is CanvasImageSource, not unknown) satisfy this without a cast. */
export type ReviewCaptureContext = {
  drawImage(source: unknown, dx: number, dy: number, dw: number, dh: number): void;
};

export type ReviewCaptureCanvas = {
  width: number;
  height: number;
  getContext(kind: '2d'): ReviewCaptureContext | null;
  toDataURL(type: string, quality: number): string;
};

export type ReviewCaptureResult =
  | Readonly<{
      ok: true;
      dataUrl: string;
      width: number;
      height: number;
      /** video.currentTime at the moment of this capture, not a stale one. */
      mediaTimeSeconds: number;
      capturedAtMs: number;
    }>
  | Readonly<{ ok: false; reason: 'no-context' | 'draw-failed' | 'encode-failed' }>;

const JPEG_QUALITY = 0.95;
// toDataURL answers this placeholder instead of throwing when the canvas
// cannot produce an image (zero-sized, among other cases) — a result that
// must not be handed to the operator as a saved JPEG.
const EMPTY_DATA_URL = 'data:,';

/** Draw and encode on a fresh canvas for each click. Without a bitmap reset,
 * a canvas tainted by one cross-origin source would also reject later exports
 * after switching to a valid source with the same dimensions. */
export function captureReviewFrame(input: Readonly<{
  source: ReviewCaptureVideo;
  createCanvas: () => ReviewCaptureCanvas;
  nowMs: () => number;
}>): ReviewCaptureResult {
  const canvas = input.createCanvas();
  canvas.width = input.source.videoWidth;
  canvas.height = input.source.videoHeight;
  const context = canvas.getContext('2d');
  if (!context) return { ok: false, reason: 'no-context' };

  // The timestamp and the pixels must come from the same instant: reading
  // these after the draw would name the file for a moment the image may no
  // longer show if this tab was paused mid-call.
  const capturedAtMs = input.nowMs();
  const mediaTimeSeconds = input.source.currentTime;
  try {
    context.drawImage(input.source, 0, 0, canvas.width, canvas.height);
  } catch {
    return { ok: false, reason: 'draw-failed' };
  }
  let dataUrl: string;
  try {
    dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } catch {
    return { ok: false, reason: 'encode-failed' };
  }
  if (!dataUrl || dataUrl === EMPTY_DATA_URL) return { ok: false, reason: 'encode-failed' };
  return { ok: true, dataUrl, width: canvas.width, height: canvas.height, mediaTimeSeconds, capturedAtMs };
}
