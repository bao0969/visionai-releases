import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendBoundedSerialBuffer,
  fuseCameraWithWifi,
  isWifiSampleFresh,
  parseWifiSensingLine,
} from './wifi-sensing.ts';

test('đọc và chuẩn hóa gói JSON từ ESP32 CSI', () => {
  const sample = parseWifiSensingLine(
    '{"type":"wifi_sensing","presence":1,"motion":82,"confidence":91,"activity":"active","rssi":-54,"device":"ESP32-C6 #1"}',
    1_000,
  );
  assert.ok(sample);
  assert.equal(sample.presence, true);
  assert.equal(sample.motion, 0.82);
  assert.equal(sample.confidence, 0.91);
  assert.equal(sample.activity, 'active');
  assert.equal(sample.rssi, -54);
  assert.equal(sample.receivedAt, 1_000);
});

test('bỏ qua log Serial và gói không có trạng thái hiện diện', () => {
  assert.equal(parseWifiSensingLine('I (123) wifi: connected'), null);
  assert.equal(parseWifiSensingLine('{"type":"debug","value":1}'), null);
  assert.equal(parseWifiSensingLine('{"motion":0.7}'), null);
});

test('dữ liệu CSI cũ không được dùng để hợp nhất', () => {
  const sample = parseWifiSensingLine('{"presence":true,"motion":0.8,"confidence":0.9}', 1_000);
  assert.equal(isWifiSampleFresh(sample, 5_999), true);
  assert.equal(isWifiSampleFresh(sample, 6_001), false);
  assert.equal(fuseCameraWithWifi(0, sample, 6_001).personPresent, false);
});

test('Wi-Fi sensing chỉ bổ sung vùng mù, không tự kết luận hành vi nguy hiểm', () => {
  const sample = parseWifiSensingLine('{"presence":true,"motion":0.9,"confidence":0.86}', 10_000);
  const fusion = fuseCameraWithWifi(0, sample, 10_500);
  assert.deepEqual(fusion, {
    active: true,
    personPresent: true,
    cameraBlindSpot: true,
    highMotion: true,
    source: 'wifi',
  });
});

test('CSI chỉ rút ngắn xác nhận hành động khi confidence đủ cao', () => {
  const weak = parseWifiSensingLine('{"presence":true,"motion":0.95,"confidence":0.5}', 10_000);
  const strong = parseWifiSensingLine('{"presence":true,"motion":0.95,"confidence":0.8}', 10_000);
  assert.equal(fuseCameraWithWifi(1, weak, 10_100).highMotion, false);
  assert.equal(fuseCameraWithWifi(1, strong, 10_100).highMotion, true);
});

test('buffer Serial không có newline bị chặn, không tăng bộ nhớ vô hạn', () => {
  assert.equal(appendBoundedSerialBuffer('1234', '5678', 7), '');
  assert.equal(appendBoundedSerialBuffer('old\n', 'latest', 7), 'latest');
  assert.equal(appendBoundedSerialBuffer('old\n', 'far-too-long', 7), '');
});

test('điểm CSI sai miền không được thay bằng độ tin cậy mặc định cao', () => {
  const sample = parseWifiSensingLine('{"presence":true,"motion":999,"confidence":999}', 10_000);
  assert.ok(sample);
  assert.equal(sample.motion, 0);
  assert.equal(sample.confidence, 0);
  assert.equal(fuseCameraWithWifi(0, sample, 10_100).active, false);
});

test('presence dạng số chỉ chấp nhận đúng 0 hoặc 1', () => {
  assert.equal(parseWifiSensingLine('{"presence":2,"confidence":0.9}'), null);
  assert.equal(parseWifiSensingLine('{"presence":-1,"confidence":0.9}'), null);
});

test('presence held by the CSI engine after motion still covers the camera blind spot', () => {
  const held = { presence: true, motion: 0, confidence: 0.02, activity: 'still' as const, rssi: -55,
    device: 'ESP32-C6 CSI', receivedAt: 10_000, state: 'PRESENCE' };
  const fusion = fuseCameraWithWifi(0, held, 10_100);
  assert.equal(fusion.cameraBlindSpot, true);
  assert.equal(fusion.highMotion, false, 'a held presence is not motion');
  assert.equal(fuseCameraWithWifi(0, { ...held, state: 'NO PRESENCE', presence: false }, 10_100).active, false);
});
