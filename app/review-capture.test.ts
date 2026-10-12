import assert from 'node:assert/strict';
import test from 'node:test';

import {
  captureReviewFrame,
  describeReviewFrameOutcome,
  REVIEW_FRAME_MAX_AGE_MS,
  reviewFrameFileName,
  reviewFrameOutcome,
  type ReviewCaptureCanvas,
  type ReviewVideoState,
} from './review-capture.ts';

const playing = (overrides: Partial<ReviewVideoState> = {}): ReviewVideoState => ({
  readyState: 2,
  paused: false,
  seeking: false,
  videoWidth: 1920,
  videoHeight: 1080,
  ...overrides,
});

/** A fake canvas/context that records what it was asked to do, so a test can
 * assert the *call*, not just the outcome — the bug this file exists to
 * catch (drawing onto a 960px canvas) would still report "ok: true" with a
 * plausible-looking result if nothing checked the actual drawImage args. */
function createFakeCanvas(options: Readonly<{
  drawImageThrows?: boolean;
  toDataURLResult?: string;
}> = {}): ReviewCaptureCanvas & {
  drawImageCalls: Array<readonly [unknown, number, number, number, number]>;
  toDataURLCalls: Array<readonly [string, number]>;
} {
  const drawImageCalls: Array<readonly [unknown, number, number, number, number]> = [];
  const toDataURLCalls: Array<readonly [string, number]> = [];
  const context = {
    drawImage(source: unknown, dx: number, dy: number, dw: number, dh: number) {
      drawImageCalls.push([source, dx, dy, dw, dh]);
      if (options.drawImageThrows) throw new Error('canvas đã bị tainted');
    },
  };
  return {
    width: 0,
    height: 0,
    drawImageCalls,
    toDataURLCalls,
    getContext: () => context,
    toDataURL: (type: string, quality: number) => {
      toDataURLCalls.push([type, quality]);
      return options.toDataURLResult ?? 'data:image/jpeg;base64,fake';
    },
  };
}

// --- The sizes this exists for: native pixels, not the scoring canvas's cap -

test('1920x1080: canvas được cấp đúng kích thước native và drawImage nhận chính nguồn + kích thước đó', () => {
  const canvas = createFakeCanvas();
  const source = { videoWidth: 1920, videoHeight: 1080, currentTime: 12.5 };
  const result = captureReviewFrame({
    source, createCanvas: () => canvas, nowMs: () => 5_000,
  });
  assert.equal(canvas.width, 1920);
  assert.equal(canvas.height, 1080);
  assert.deepEqual(canvas.drawImageCalls, [[source, 0, 0, 1920, 1080]]);
  assert.deepEqual(canvas.toDataURLCalls, [['image/jpeg', 0.95]]);
  assert.deepEqual(result, {
    ok: true, dataUrl: 'data:image/jpeg;base64,fake', width: 1920, height: 1080,
    mediaTimeSeconds: 12.5, capturedAtMs: 5_000,
  });
});

test('2560x1440 (ngoài giới hạn 1920 của canvas worker dao): vẫn vẽ đúng kích thước native, không bị co lại', () => {
  const canvas = createFakeCanvas();
  const source = { videoWidth: 2560, videoHeight: 1440, currentTime: 3 };
  captureReviewFrame({ source, createCanvas: () => canvas, nowMs: () => 1_000 });
  assert.equal(canvas.width, 2560);
  assert.equal(canvas.height, 1440);
  // The exact bug this guards against: an implementation that reused the
  // 960px-capped scoring canvas, or clamped width/height itself, would have
  // called drawImage with 960 here instead of the source's own size.
  assert.deepEqual(canvas.drawImageCalls, [[source, 0, 0, 2560, 1440]]);
});

test('tên file mang đúng kích thước đã chụp, không phải 960 hay 1920 cố định', () => {
  assert.equal(
    reviewFrameFileName(Date.UTC(2026, 9, 12, 1, 2, 3), 2560, 1440),
    'camera-review-2560x1440-2026-10-12T01-02-03-000Z.jpg',
  );
});

// --- A tainted canvas never recovers: a fresh one is made every call -------

test('canvas bị tainted ở lần chụp trước không ảnh hưởng lần chụp sau cùng kích thước', () => {
  const taintedCanvas = createFakeCanvas({ drawImageThrows: true });
  const cleanCanvas = createFakeCanvas();
  let created = 0;
  const createCanvas = () => {
    created += 1;
    return created === 1 ? taintedCanvas : cleanCanvas;
  };
  const source = { videoWidth: 1280, videoHeight: 720, currentTime: 0 };

  const first = captureReviewFrame({ source, createCanvas, nowMs: () => 1 });
  assert.deepEqual(first, { ok: false, reason: 'draw-failed' });

  // Same size as the failed attempt: if the capture reused one canvas (a
  // module-level ref) it would still be tainted and this would fail too.
  const second = captureReviewFrame({ source, createCanvas, nowMs: () => 2 });
  assert.equal(created, 2);
  assert.equal(second.ok, true);
  assert.deepEqual(cleanCanvas.drawImageCalls, [[source, 0, 0, 1280, 720]]);
});

// --- Draw/encode failures actually go through the capture, not readiness ---

test('getContext trả về null thì báo no-context, không throw', () => {
  const canvas: ReviewCaptureCanvas = { width: 0, height: 0, getContext: () => null, toDataURL: () => '' };
  const result = captureReviewFrame({
    source: { videoWidth: 640, videoHeight: 480, currentTime: 0 },
    createCanvas: () => canvas,
    nowMs: () => 0,
  });
  assert.deepEqual(result, { ok: false, reason: 'no-context' });
});

test('drawImage throw (canvas tainted) báo draw-failed', () => {
  const canvas = createFakeCanvas({ drawImageThrows: true });
  const result = captureReviewFrame({
    source: { videoWidth: 640, videoHeight: 480, currentTime: 0 },
    createCanvas: () => canvas,
    nowMs: () => 0,
  });
  assert.deepEqual(result, { ok: false, reason: 'draw-failed' });
});

test('toDataURL throw báo encode-failed', () => {
  const canvas = createFakeCanvas();
  canvas.toDataURL = () => { throw new Error('encoder refused'); };
  const result = captureReviewFrame({
    source: { videoWidth: 640, videoHeight: 480, currentTime: 0 },
    createCanvas: () => canvas,
    nowMs: () => 0,
  });
  assert.deepEqual(result, { ok: false, reason: 'encode-failed' });
});

test('"data:," (canvas vượt khả năng mã hoá) không được coi là ảnh JPEG thành công', () => {
  const canvas = createFakeCanvas({ toDataURLResult: 'data:,' });
  const result = captureReviewFrame({
    source: { videoWidth: 640, videoHeight: 480, currentTime: 0 },
    createCanvas: () => canvas,
    nowMs: () => 0,
  });
  assert.deepEqual(result, { ok: false, reason: 'encode-failed' });
});

// --- Readiness gate: unchanged behaviour, plus the edge cases fixed here ---

test('camera chưa chạy thì không chụp', () => {
  assert.equal(
    reviewFrameOutcome({ running: false, video: playing(), lastFrameAtMs: 9_000, nowMs: 9_000 }),
    'not-running',
  );
});

test('không có phần tử video thì không chụp', () => {
  assert.equal(
    reviewFrameOutcome({ running: true, video: null, lastFrameAtMs: 9_000, nowMs: 9_000 }),
    'no-video',
  );
});

test('video đang paused hoặc seeking hoặc readyState dưới HAVE_CURRENT_DATA thì không chụp', () => {
  assert.equal(
    reviewFrameOutcome({
      running: true, video: playing({ paused: true }), lastFrameAtMs: 9_000, nowMs: 9_000,
    }),
    'not-playing',
  );
  assert.equal(
    reviewFrameOutcome({
      running: true, video: playing({ seeking: true }), lastFrameAtMs: 9_000, nowMs: 9_000,
    }),
    'not-playing',
  );
  assert.equal(
    reviewFrameOutcome({
      running: true, video: playing({ readyState: 1 }), lastFrameAtMs: 9_000, nowMs: 9_000,
    }),
    'not-playing',
  );
});

test('vòng suy luận chưa từng chấm điểm khung nào (null hoặc 0) thì không chụp', () => {
  assert.equal(
    reviewFrameOutcome({ running: true, video: playing(), lastFrameAtMs: null, nowMs: 9_000 }),
    'stale',
  );
  // 0 is a real epoch timestamp, not "never scored" — but this codebase's
  // convention (and the inline check this helper replaced) treats it the
  // same as null, so a camera that started at Date.now() === 0 in a test
  // clock cannot read as freshly scored by coincidence.
  assert.equal(
    reviewFrameOutcome({ running: true, video: playing(), lastFrameAtMs: 0, nowMs: 500 }),
    'stale',
  );
});

test('khung chấm điểm cuối quá cũ (stream đứng hình) thì không chụp; đúng mốc thì được', () => {
  assert.equal(
    reviewFrameOutcome({
      running: true, video: playing(), lastFrameAtMs: 9_000, nowMs: 9_000 + REVIEW_FRAME_MAX_AGE_MS + 1,
    }),
    'stale',
  );
  assert.equal(
    reviewFrameOutcome({
      running: true, video: playing(), lastFrameAtMs: 9_000, nowMs: 9_000 + REVIEW_FRAME_MAX_AGE_MS,
    }),
    'ready',
  );
});

test('đồng hồ lùi (nowMs trước lastFrameAtMs) không đọc thành khung mới hơn thực tế', () => {
  assert.equal(
    reviewFrameOutcome({ running: true, video: playing(), lastFrameAtMs: 9_000, nowMs: 8_000 }),
    'stale',
  );
});

test('video chưa có kích thước (metadata chưa tới) thì không chụp', () => {
  assert.equal(
    reviewFrameOutcome({
      running: true, video: playing({ videoWidth: 0, videoHeight: 0 }), lastFrameAtMs: 9_000, nowMs: 9_000,
    }),
    'no-dimensions',
  );
});

test('mỗi lý do từ chối có một câu rõ ràng, không nhắc HD/kích thước làm bằng chứng chất lượng', () => {
  for (const outcome of ['not-running', 'no-video', 'not-playing', 'stale', 'no-dimensions'] as const) {
    const message = describeReviewFrameOutcome(outcome);
    assert.ok(message.length > 0);
    assert.ok(!/\bHD\b/i.test(message));
  }
});
