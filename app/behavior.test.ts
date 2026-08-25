import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeFrameSample,
  cameraQualityMessage,
  isInferenceRunCurrent,
  updateCameraQualityTimer,
} from './behavior.ts';

function solidFrame(width: number, height: number, value: number) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    pixels[index * 4] = value;
    pixels[index * 4 + 1] = value;
    pixels[index * 4 + 2] = value;
    pixels[index * 4 + 3] = 255;
  }
  return pixels;
}

test('khung hình tối kéo dài được coi là tín hiệu camera không dùng được', () => {
  const analysis = analyzeFrameSample(solidFrame(8, 8, 3), 8, 8);
  assert.equal(analysis.compromised, true);
  assert.equal(analysis.reason, 'too-dark');
  assert.match(cameraQualityMessage(analysis.reason), /tối|che/);
});

test('khung hình lóa trắng được chặn trước khi tạo kết luận hành vi', () => {
  const analysis = analyzeFrameSample(solidFrame(8, 8, 252), 8, 8);
  assert.equal(analysis.compromised, true);
  assert.equal(analysis.reason, 'overexposed');
  assert.match(cameraQualityMessage(analysis.reason), /lóa|dữ liệu/);
});

test('ảnh có cấu trúc và tương phản không bị coi là camera bị che', () => {
  const pixels = solidFrame(8, 8, 0);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const value = (x + y) % 2 ? 215 : 35;
      const offset = (y * 8 + x) * 4;
      pixels[offset] = value;
      pixels[offset + 1] = value;
      pixels[offset + 2] = value;
    }
  }
  const analysis = analyzeFrameSample(pixels, 8, 8);
  assert.equal(analysis.compromised, false);
  assert.equal(analysis.reason, 'ok');
});

test('điểm chuyển động được chuẩn hóa và bằng 0 nếu ảnh không đổi', () => {
  const previous = analyzeFrameSample(solidFrame(8, 8, 50), 8, 8);
  const unchanged = analyzeFrameSample(solidFrame(8, 8, 50), 8, 8, previous.grayscale);
  const changed = analyzeFrameSample(solidFrame(8, 8, 180), 8, 8, previous.grayscale);
  assert.equal(unchanged.motion, 0);
  assert.ok(changed.motion > 0.4 && changed.motion < 0.6);
});

test('kết quả inference cũ bị loại sau khi dừng hoặc khởi động camera mới', () => {
  assert.equal(isInferenceRunCurrent(true, 7, 7), true);
  assert.equal(isInferenceRunCurrent(false, 7, 7), false);
  assert.equal(isInferenceRunCurrent(true, 7, 8), false);
});

test('timer chất lượng camera bắt đầu lại khi nguyên nhân lỗi thay đổi', () => {
  const dark = updateCameraQualityTimer('ok', 0, 'too-dark', 10_000);
  assert.deepEqual(dark, { reason: 'too-dark', since: 10_000 });
  const stillDark = updateCameraQualityTimer(dark.reason, dark.since, 'too-dark', 11_300);
  assert.equal(stillDark.since, 10_000);
  const glare = updateCameraQualityTimer(
    stillDark.reason,
    stillDark.since,
    'overexposed',
    11_300,
  );
  assert.deepEqual(glare, { reason: 'overexposed', since: 11_300 });
});
