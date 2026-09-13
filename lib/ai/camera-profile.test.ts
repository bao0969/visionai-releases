import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeCameraProfile,
  parseCameraProfile,
  profileMinimumWidthRatio,
} from './camera-profile.ts';

const CALIBRATION = {
  calibratedAt: '2026-09-13T00:00:00Z',
  method: 'annotated-frames',
  frameWidth: 1920,
  frameHeight: 1080,
  sampleCount: 120,
};

test('camera profile hợp lệ giữ lens và recognition config tách khỏi model', () => {
  const profile = parseCameraProfile({
    version: 1,
    cameraId: 'office-01',
    lens: { correctionEnabled: false, coefficients: null },
    recognition: { minimumPersonPixels: 40, preferredSource: 'rtsp' },
    zones: {},
  });
  assert.equal(profile.cameraId, 'office-01');
  assert.equal(profile.recognition.preferredSource, 'rtsp');
});

test('không bật lens correction mặc định nếu chưa có benchmark', () => {
  const profile = parseCameraProfile({ version: 1, cameraId: 'office-01' });
  assert.equal(profile.lens.correctionEnabled, false);
  assert.equal(profile.recognition.preferredSource, 'auto');
});

test('camera profile từ chối id và kích thước người không hợp lệ', () => {
  assert.throws(() => parseCameraProfile({ version: 1, cameraId: '../secret' }), /cameraId/);
  assert.throws(() => parseCameraProfile({ version: 1, cameraId: 'office', recognition: { minimumPersonPixels: -1 } }), /minimumPersonPixels/);
});

// --- Calibration gates every per-camera override ----------------------------
// A per-camera minimum person size decides who is eligible for an alert at all,
// and lens coefficients move every box. Both may only come from a measurement.

test('profile chưa calibrate không áp ngưỡng riêng của camera', () => {
  const profile = parseCameraProfile({
    version: 1,
    cameraId: 'office-01',
    recognition: { minimumPersonPixels: 120 },
  });
  assert.equal(profile.calibration, null);
  assert.equal(profileMinimumWidthRatio(profile), null, 'phải dùng ngưỡng mặc định');
  assert.match(describeCameraProfile(profile), /chưa calibrate/);
});

test('profile đã calibrate áp ngưỡng theo độ phân giải đã đo', () => {
  const profile = parseCameraProfile({
    version: 1,
    cameraId: 'office-01',
    recognition: { minimumPersonPixels: 96 },
    calibration: CALIBRATION,
  });
  assert.equal(profileMinimumWidthRatio(profile), 96 / 1920);
  assert.match(describeCameraProfile(profile), /120 mẫu @ 1920x1080/);
});

test('lens correction không bật được khi chưa calibrate, dù config yêu cầu', () => {
  const uncalibrated = parseCameraProfile({
    version: 1,
    cameraId: 'office-01',
    lens: { correctionEnabled: true, coefficients: [0.1, -0.02] },
  });
  assert.equal(uncalibrated.lens.correctionEnabled, false);
  assert.deepEqual(uncalibrated.lens.coefficients, [0.1, -0.02], 'hệ số vẫn được giữ để calibrate sau');

  const calibrated = parseCameraProfile({
    version: 1,
    cameraId: 'office-01',
    lens: { correctionEnabled: true, coefficients: [0.1, -0.02] },
    calibration: CALIBRATION,
  });
  assert.equal(calibrated.lens.correctionEnabled, true);
});

test('lens correction cần cả hệ số, không chỉ calibration', () => {
  const profile = parseCameraProfile({
    version: 1,
    cameraId: 'office-01',
    lens: { correctionEnabled: true, coefficients: null },
    calibration: CALIBRATION,
  });
  assert.equal(profile.lens.correctionEnabled, false);
});

test('calibration thiếu trường hoặc vô nghĩa bị bỏ qua, không được coi là đã đo', () => {
  for (const broken of [
    { ...CALIBRATION, calibratedAt: 'hôm qua' },
    { ...CALIBRATION, method: '   ' },
    { ...CALIBRATION, frameWidth: 0 },
    { ...CALIBRATION, sampleCount: 0 },
    'đã calibrate rồi',
  ]) {
    const profile = parseCameraProfile({ version: 1, cameraId: 'office-01', calibration: broken });
    assert.equal(profile.calibration, null, `phải từ chối: ${JSON.stringify(broken)}`);
  }
});
