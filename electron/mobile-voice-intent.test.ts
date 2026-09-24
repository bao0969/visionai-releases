import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMobileVoiceIntent } from './mobile-voice-intent.ts';

test('Vietnamese commands from a finalized phone transcript', () => {
  assert.deepEqual(parseMobileVoiceIntent('AI, quay sang trái một chút.'), { intent: 'camera.pan_left', amount: 'small' });
  assert.deepEqual(parseMobileVoiceIntent('ai xoay phai nhieu hon'), { intent: 'camera.pan_right', amount: 'large' });
  assert.equal(parseMobileVoiceIntent('nhìn lên')?.intent, 'camera.tilt_up');
  assert.equal(parseMobileVoiceIntent('nhin xuong')?.intent, 'camera.tilt_down');
  assert.equal(parseMobileVoiceIntent('AI phóng to')?.intent, 'camera.zoom_in');
  assert.equal(parseMobileVoiceIntent('thu nho')?.intent, 'camera.zoom_out');
  assert.equal(parseMobileVoiceIntent('về vị trí ban đầu')?.intent, 'camera.goto_home');
});

test('stop wins and ordinary conversation does not move the camera', () => {
  assert.equal(parseMobileVoiceIntent('AI quay trái rồi dừng lại')?.intent, 'camera.stop');
  assert.equal(parseMobileVoiceIntent('Hôm nay trời đẹp quá'), null);
  assert.equal(parseMobileVoiceIntent(''), null);
});
