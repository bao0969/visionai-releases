import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ImouCameraUnavailableError, imouDeviceState, imouOperatorMessage, imouStreamId, playlistHasMedia, requestedImouStreamId,
} from './imou.ts';

test('mặc định dùng luồng phụ SD (streamId 1)', () => {
  assert.equal(imouStreamId(undefined), 1);
  assert.equal(imouStreamId(''), 1);
  assert.equal(imouStreamId('sd'), 1);
  assert.equal(imouStreamId('1080p'), 1);
});

test('IMOU_STREAM_QUALITY=hd chọn luồng chính (streamId 0)', () => {
  assert.equal(imouStreamId('hd'), 0);
  assert.equal(imouStreamId(' HD '), 0);
});

test('trình duyệt xin SD thì luôn được SD; không ai xin được HD khi máy chủ chưa bật', () => {
  assert.equal(requestedImouStreamId('sd', 'hd'), 1);
  assert.equal(requestedImouStreamId(null, 'hd'), 0);
  assert.equal(requestedImouStreamId('hd', undefined), 1);
  assert.equal(requestedImouStreamId('hd', 'sd'), 1);
});

test('deviceOnline: 1 online, 0 offline, 4 ngủ, còn lại không rõ', () => {
  assert.equal(imouDeviceState('1'), 'online');
  assert.equal(imouDeviceState('0'), 'offline');
  assert.equal(imouDeviceState(0), 'offline');
  assert.equal(imouDeviceState('4'), 'dormant');
  assert.equal(imouDeviceState('3'), 'unknown');
  assert.equal(imouDeviceState(undefined), 'unknown');
});

test('camera offline hoặc đang ngủ có câu riêng cho người vận hành', () => {
  assert.match(imouOperatorMessage(new ImouCameraUnavailableError('offline')), /offline.*nguồn điện và Wi-Fi/);
  assert.match(imouOperatorMessage(new ImouCameraUnavailableError('dormant')), /chế độ ngủ/);
});

test('lời nhắn lỗi Imou không lộ chữ của nhà cung cấp', () => {
  const vendor = new Error('OP1009: appId abc123 sign invalid for device 7F0123456789');
  const message = imouOperatorMessage(vendor);
  assert.equal(message, 'Không thể kết nối Imou Cloud. Kiểm tra cấu hình camera trên máy chủ.');
  assert.doesNotMatch(message, /abc123|7F0123456789|OP1009/);
  assert.equal(imouOperatorMessage(new Error('Imou Cloud không phản hồi sau 8s (accessToken).')),
    'Imou Cloud không phản hồi. Thử lại sau ít phút.');
  assert.equal(imouOperatorMessage(new Error('Chưa cấu hình đầy đủ biến môi trường Imou trên máy chủ.')),
    'Máy chủ chưa cấu hình đầy đủ camera Imou.');
});

test('playlist rỗng (camera không gửi hình) khác playlist có đoạn video', () => {
  assert.equal(playlistHasMedia('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n'), false);
  assert.equal(playlistHasMedia('#EXTM3U\r\n#EXTINF:4.0,\r\nseg-1.ts\r\n'), true);
  assert.equal(playlistHasMedia('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlive/index.m3u8\n'), true);
});
