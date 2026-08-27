import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCameraProfile } from './camera-profile.ts';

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
