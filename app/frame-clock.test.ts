import assert from 'node:assert/strict';
import test from 'node:test';
import {
  contributesEvidence,
  createFrameClock,
  sampleFrameClock,
  type FrameClockState,
  type FrameReading,
} from './frame-clock.ts';

const read = (overrides: Partial<FrameReading> & Pick<FrameReading, 'mediaTime' | 'now'>): FrameReading =>
  ({ readyState: 4, ...overrides });

function run(readings: readonly FrameReading[], staleAfterMs?: number) {
  let state: FrameClockState = createFrameClock();
  return readings.map((reading) => {
    const result = sampleFrameClock(state, reading, staleAfterMs);
    state = result.state;
    return result.sample;
  });
}

test('media time tiến lên là khung hình mới, frameId tăng', () => {
  const samples = run([
    read({ mediaTime: 1.0, now: 0 }),
    read({ mediaTime: 1.04, now: 40 }),
    read({ mediaTime: 1.08, now: 80 }),
  ]);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'fresh', 'fresh']);
  assert.deepEqual(samples.map((item) => item.frameId), [1, 2, 3]);
  assert.deepEqual(samples.map((item) => item.mediaTime), [1.0, 1.04, 1.08]);
});

// --- The core regression: a frozen stream with a healthy readyState ---
// readyState stays >= 2 on the last decoded frame, so the old "readyState >= 2
// means the stream is alive" check let one frozen image be re-scored forever,
// accumulating evidence until every temporal rule confirmed.

test('luồng đứng hình dù readyState vẫn >= 2 thì không được cộng bằng chứng', () => {
  const samples = run([
    read({ mediaTime: 5.0, now: 0 }),
    read({ mediaTime: 5.0, now: 200 }),
    read({ mediaTime: 5.0, now: 800 }),
    read({ mediaTime: 5.0, now: 3_000 }),
  ], 700);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'repeat', 'stale', 'stale']);
  assert.deepEqual(samples.map((item) => item.frameId), [1, 1, 1, 1], 'một khung hình chỉ được tính một lần');
  assert.deepEqual(samples.map(contributesEvidence), [true, false, false, false]);
  assert.equal(samples[3].frozenForMs, 3_000);
});

test('cảnh tĩnh nhưng camera còn chạy vẫn được xử lý bình thường', () => {
  // Identical pixels every frame; only the media clock proves the feed is live.
  const samples = run([
    read({ mediaTime: 10.0, now: 0 }),
    read({ mediaTime: 10.2, now: 2_000 }),
    read({ mediaTime: 10.4, now: 4_000 }),
  ], 700);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'fresh', 'fresh']);
  assert.deepEqual(samples.map(contributesEvidence), [true, true, true]);
});

test('thời gian thực trôi qua không biến khung hình cũ thành khung hình mới', () => {
  const samples = run([
    read({ mediaTime: 2.0, now: 0 }),
    read({ mediaTime: 2.0, now: 60_000 }),
  ], 700);
  assert.equal(samples[1].status, 'stale');
  assert.equal(samples[1].frameId, 1);
});

test('presentedFrames được ưu tiên hơn so sánh mediaTime khi trình duyệt cung cấp', () => {
  // A camera whose timestamps are quantised can report the same mediaTime for
  // two genuinely different frames; presentedFrames is exact.
  const samples = run([
    read({ mediaTime: 3.0, now: 0, presentedFrames: 10 }),
    read({ mediaTime: 3.0, now: 40, presentedFrames: 11 }),
    read({ mediaTime: 3.0, now: 80, presentedFrames: 11 }),
  ], 700);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'fresh', 'repeat']);
  assert.deepEqual(samples.map((item) => item.frameId), [1, 2, 2]);
});

test('readyState thấp là không dùng được, không phải đứng hình', () => {
  const samples = run([
    read({ mediaTime: 1.0, now: 0 }),
    read({ mediaTime: 1.0, now: 100, readyState: 1 }),
  ]);
  assert.equal(samples[1].status, 'unusable');
  assert.equal(contributesEvidence(samples[1]), false);
  assert.equal(samples[1].discontinuity, true, 'mất khung hình là một gián đoạn');
});

test('đang seek thì khung hình không thuộc vị trí nào', () => {
  const samples = run([
    read({ mediaTime: 1.0, now: 0 }),
    read({ mediaTime: 1.0, now: 50, seeking: true }),
    read({ mediaTime: 30.0, now: 100 }),
  ]);
  assert.equal(samples[1].status, 'unusable');
  assert.equal(samples[2].status, 'fresh');
  assert.equal(samples[2].discontinuity, true, 'sau seek phải reset bằng chứng thời gian');
});

test('media time nhảy về sau (reconnect) là khung hình mới nhưng gián đoạn', () => {
  const samples = run([
    read({ mediaTime: 120.0, now: 0 }),
    read({ mediaTime: 0.2, now: 100 }),
    read({ mediaTime: 0.24, now: 140 }),
  ]);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'fresh', 'fresh']);
  assert.equal(samples[1].discontinuity, true);
  assert.equal(samples[2].discontinuity, false);
});

test('khung hình đầu tiên sau khi đứng hình được đánh dấu gián đoạn', () => {
  const samples = run([
    read({ mediaTime: 4.0, now: 0 }),
    read({ mediaTime: 4.0, now: 2_000 }),
    read({ mediaTime: 4.04, now: 2_040 }),
    read({ mediaTime: 4.08, now: 2_080 }),
  ], 700);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'stale', 'fresh', 'fresh']);
  assert.equal(samples[2].discontinuity, true, 'bằng chứng tích trước lúc đứng hình phải bị bỏ');
  assert.equal(samples[3].discontinuity, false);
});

test('mediaTime không hữu hạn bị coi là không dùng được', () => {
  const samples = run([read({ mediaTime: Number.NaN, now: 0 })]);
  assert.equal(samples[0].status, 'unusable');
});

// --- The compositor is not the stream -----------------------------------
// `presentedFrames` counts frames the compositor painted. A hidden tab, a
// minimised window or an off-screen player stops the painting, not the feed.
// Treating that stalled counter as proof of a frozen stream took detection
// offline on a healthy camera and made the Imou source reconnect for nothing.

test('presentedFrames đứng yên không phủ nhận media time đang tiến lên', () => {
  const samples = run([
    read({ mediaTime: 3.0, now: 0, presentedFrames: 7 }),
    read({ mediaTime: 3.2, now: 200, presentedFrames: 7 }),
    read({ mediaTime: 3.4, now: 400, presentedFrames: 7 }),
    read({ mediaTime: 3.6, now: 3_000, presentedFrames: 7 }),
  ], 700);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'fresh', 'fresh', 'fresh']);
  assert.deepEqual(samples.map(contributesEvidence), [true, true, true, true]);
  assert.deepEqual(samples.map((item) => item.frameId), [1, 2, 3, 4]);
});

test('luồng đứng hình thật vẫn bị bắt khi presentedFrames cũng đứng yên', () => {
  // Both signals agree the stream is dead: this must still be caught.
  const samples = run([
    read({ mediaTime: 9.0, now: 0, presentedFrames: 7 }),
    read({ mediaTime: 9.0, now: 200, presentedFrames: 7 }),
    read({ mediaTime: 9.0, now: 3_000, presentedFrames: 7 }),
  ], 700);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'repeat', 'stale']);
  assert.deepEqual(samples.map(contributesEvidence), [true, false, false]);
});

test('chưa có báo cáo rVFC nào thì so sánh bằng media time', () => {
  // The live loop passes `presentedFrames: undefined` until the browser has
  // actually reported a frame. It must not fabricate a counter value.
  const samples = run([
    read({ mediaTime: 1.0, now: 0, presentedFrames: undefined }),
    read({ mediaTime: 1.04, now: 40, presentedFrames: undefined }),
    read({ mediaTime: 1.08, now: 80, presentedFrames: undefined }),
  ], 700);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'fresh', 'fresh']);
});

test('cả hai tín hiệu cùng tiến là khung hình mới, không mâu thuẫn nhau', () => {
  const samples = run([
    read({ mediaTime: 1.0, now: 0, presentedFrames: 100 }),
    read({ mediaTime: 1.04, now: 40, presentedFrames: 101 }),
    read({ mediaTime: 1.08, now: 80, presentedFrames: 102 }),
  ], 700);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'fresh', 'fresh']);
  assert.deepEqual(samples.map((item) => item.frameId), [1, 2, 3]);
});

test('tab ẩn 60 giây rồi quay lại: đứng hình khi bị pause, chạy tiếp khi hiện lại', () => {
  // Chromium pauses video-only media in a hidden tab. Media time stops, so the
  // clock must call it stale — the guard that stops this becoming a reconnect
  // lives in isStreamStalled(), which reads the element's paused flag.
  const samples = run([
    read({ mediaTime: 10.0, now: 0 }),
    read({ mediaTime: 10.0, now: 30_000 }),
    read({ mediaTime: 10.0, now: 60_000 }),
    // Foreground again: playback resumes and the detector must pick straight up.
    read({ mediaTime: 10.04, now: 60_040 }),
    read({ mediaTime: 10.08, now: 60_080 }),
  ], 700);
  assert.deepEqual(samples.map((item) => item.status), ['fresh', 'stale', 'stale', 'fresh', 'fresh']);
  assert.equal(samples[3].discontinuity, true, 'bằng chứng tích trước lúc ẩn tab phải bị bỏ');
  assert.equal(samples[4].discontinuity, false, 'rồi chạy tiếp bình thường');
  assert.deepEqual(samples.map(contributesEvidence), [true, false, false, true, true]);
});
