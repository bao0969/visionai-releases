import assert from 'node:assert/strict';
import test from 'node:test';

import {
  hlsFatalKind,
  isStreamStalled,
  STREAM_STALL_RECOVERY_MS,
  hlsRecoveryDelay,
  MAX_HLS_RECOVERY_ATTEMPTS,
  planHlsRecovery,
  createHlsStallBurstState,
  recordHlsShortStall,
  readImouLiveAnswer,
  imouSourceRetryDelay,
  IMOU_SOURCE_RETRY_MS,
  IMOU_CAMERA_UNAVAILABLE_RETRY_MS,
  imouLiveEndpoint,
  shouldFallBackToSd,
} from './hls-recovery.ts';

test('lỗi mạng: thử lại nguồn cũ một lần rồi phải xin URL mới', () => {
  // The Imou media ticket expires after five minutes. Retrying the same URL
  // after that can never succeed, so the plan has to escalate to a new one.
  assert.deepEqual(planHlsRecovery('network', 1), { action: 'restart-load', delayMs: 1_000 });
  assert.equal(planHlsRecovery('network', 2).action, 'reload-source');
  assert.equal(planHlsRecovery('network', 3).action, 'reload-source');
});

test('lỗi media: dựng lại buffer tại chỗ hai lần rồi mới đổi nguồn', () => {
  assert.equal(planHlsRecovery('media', 1).action, 'recover-media');
  assert.equal(planHlsRecovery('media', 2).action, 'recover-media');
  assert.equal(planHlsRecovery('media', 3).action, 'reload-source');
});

test('hết lượt thì phải dừng hẳn, không thử lại vô hạn', () => {
  assert.equal(planHlsRecovery('network', MAX_HLS_RECOVERY_ATTEMPTS + 1).action, 'give-up');
  assert.equal(planHlsRecovery('media', MAX_HLS_RECOVERY_ATTEMPTS + 1).action, 'give-up');
  // A camera that cannot come back must say so rather than hammer the vendor
  // cloud in a loop that looks like monitoring.
  assert.equal(planHlsRecovery('other', 1).action, 'give-up');
});

test('độ trễ tăng dần và có trần', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map(hlsRecoveryDelay),
    [1_000, 2_000, 4_000, 8_000, 8_000, 8_000],
  );
  assert.equal(hlsRecoveryDelay(0), 1_000);
});

test('loại lỗi lạ không được đoán bừa thành có thể phục hồi', () => {
  assert.equal(hlsFatalKind('networkError'), 'network');
  assert.equal(hlsFatalKind('mediaError'), 'media');
  assert.equal(hlsFatalKind('keySystemError'), 'other');
  assert.equal(hlsFatalKind(undefined), 'other');
  assert.equal(hlsFatalKind(7), 'other');
});

test('luồng chết lặng lẽ cũng phải được coi là chết', () => {
  // Watched in production: the Imou feed stopped producing frames, the frame
  // clock reported it frozen for minutes, and hls.js raised nothing fatal. A
  // fatal error is one way a stream dies; silence is the other.
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS), true);
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS + 1), true);
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS - 1), false);
  // Ordinary jitter must not tear down a stream that is about to recover: the
  // live-edge watchdog alone tolerates six seconds of drift.
  assert.equal(isStreamStalled(6_000), false);
  assert.equal(isStreamStalled(0), false);
  assert.equal(isStreamStalled(Number.NaN), false);
});

test('video bị trình duyệt tạm dừng không được coi là luồng chết', () => {
  // A background tab has its video-only media paused to save power, which stops
  // media time exactly like a frozen stream does. Without this the dashboard
  // would reconnect on a timer while nobody was looking, spend its whole budget
  // on a healthy stream, and then stop the camera by itself.
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS * 10, true), false);
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS * 10, false), true);
  // MSE video can stop advancing in a hidden tab while `paused` remains false.
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS * 10, false, false), false);
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS * 10, false, true), true);
  // The default stays the strict reading, so a caller that forgets the flag
  // errs towards reconnecting rather than towards sitting blind.
  assert.equal(isStreamStalled(STREAM_STALL_RECOVERY_MS * 10), true);
});

test('ba đợt đứng hình ngắn trong một phút xin nguồn mới một lần', () => {
  let state = createHlsStallBurstState(0);
  for (const at of [130_000, 145_000]) {
    const result = recordHlsShortStall(state, at);
    assert.equal(result.refreshSource, false);
    state = result.state;
  }
  const burst = recordHlsShortStall(state, 160_000);
  assert.equal(burst.refreshSource, true);
  assert.equal(recordHlsShortStall(burst.state, 170_000).refreshSource, false);
});

test('đứng hình rời rạc hoặc nguồn mới tải chưa lâu không gây kết nối lại', () => {
  let state = createHlsStallBurstState(0);
  for (const at of [20_000, 40_000, 80_000, 100_000]) {
    const result = recordHlsShortStall(state, at);
    assert.equal(result.refreshSource, false);
    state = result.state;
  }
  state = createHlsStallBurstState(200_000);
  for (const at of [210_000, 220_000, 230_000]) {
    const result = recordHlsShortStall(state, at);
    assert.equal(result.refreshSource, false);
    state = result.state;
  }
  assert.equal(recordHlsShortStall(state, 190_000).refreshSource, false);
});

test('/api/imou/live: link, camera offline/ngủ và lỗi khác được tách riêng', () => {
  assert.deepEqual(readImouLiveAnswer(200, { hlsUrl: '/api/imou/media?ticket=x' }),
    { kind: 'ok', hlsUrl: '/api/imou/media?ticket=x', quality: 'sd' });
  assert.deepEqual(readImouLiveAnswer(200, { hlsUrl: '/api/imou/media?ticket=x', quality: 'hd' }),
    { kind: 'ok', hlsUrl: '/api/imou/media?ticket=x', quality: 'hd' });
  assert.equal((readImouLiveAnswer(200, { hlsUrl: 'u', quality: '4k' }) as { quality: string }).quality, 'sd');
  assert.deepEqual(readImouLiveAnswer(503, { error: 'Camera Imou đang offline.', camera: 'offline' }),
    { kind: 'camera-unavailable', message: 'Camera Imou đang offline.' });
  assert.equal(readImouLiveAnswer(503, { error: 'x', camera: 'dormant' }).kind, 'camera-unavailable');
  assert.deepEqual(readImouLiveAnswer(502, { error: 'Không thể kết nối Imou Cloud.' }),
    { kind: 'failed', message: 'Không thể kết nối Imou Cloud.' });
  assert.equal(readImouLiveAnswer(503, { error: 'x' }).kind, 'failed');
  assert.equal(readImouLiveAnswer(200, {}).kind, 'failed');
  assert.deepEqual(readImouLiveAnswer(500, null), { kind: 'failed', message: 'Không lấy được luồng Imou Cloud.' });
});

test('camera offline thì hỏi lại mỗi phút, lỗi khác vẫn thử lại sau 15 giây', () => {
  assert.equal(imouSourceRetryDelay(false), IMOU_SOURCE_RETRY_MS);
  assert.equal(imouSourceRetryDelay(true), IMOU_CAMERA_UNAVAILABLE_RETRY_MS);
  assert.ok(IMOU_CAMERA_UNAVAILABLE_RETRY_MS >= 4 * IMOU_SOURCE_RETRY_MS);
});

test('HD lỗi giải mã thì chuyển ngay về SD, lỗi mạng hoặc đang SD thì giữ kế hoạch cũ', () => {
  assert.equal(shouldFallBackToSd('hd', 'media', 'bufferAddCodecError'), true);
  assert.equal(shouldFallBackToSd('hd', 'media'), true);
  assert.equal(shouldFallBackToSd('hd', 'other', 'manifestIncompatibleCodecsError'), true);
  assert.equal(shouldFallBackToSd('hd', 'network', 'fragLoadError'), false);
  assert.equal(shouldFallBackToSd('sd', 'media', 'bufferAddCodecError'), false);
});

test('sau khi HD hỏng, mọi lần xin nguồn (kể cả refresh vé) đều xin SD', () => {
  assert.equal(imouLiveEndpoint(false), '/api/imou/live');
  assert.equal(imouLiveEndpoint(true), '/api/imou/live?quality=sd');
});
