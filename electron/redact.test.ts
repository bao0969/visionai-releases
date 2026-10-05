import assert from 'node:assert/strict';
import test from 'node:test';
import { describeFailure, redactCredentials, redactedErrorMessage } from './stream-sessions.ts';

/** The two shapes the task named, plus the one that breaks naive regexes: a
 * password with an un-encoded `@` in it, which cameras accept. */
const CASES = [
  { url: 'rtsp://admin:matkhau@10.0.0.5/live', secret: 'matkhau', host: '10.0.0.5' },
  { url: 'rtsps://user:matkhau%40x@example.local:554/stream', secret: 'matkhau%40x', host: 'example.local' },
  { url: 'rtsp://admin:matkhau@x@192.168.1.50:554/stream1', secret: 'matkhau@x', host: '192.168.1.50' },
] as const;

for (const { url, secret, host } of CASES) {
  test(`không còn bí mật nào của ${host} sau khi redact`, () => {
    const redacted = redactCredentials(`Error opening input file ${url}.`);
    assert.doesNotMatch(redacted, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(redacted, /admin|user(?!info)/);
    // Chẩn đoán vẫn dùng được: còn host, còn đường dẫn.
    assert.ok(redacted.includes(host), `mất host trong: ${redacted}`);
  });
}

test('thông điệp lỗi hữu ích không bị phá', () => {
  // Bốn thông điệp mà người vận hành thật sự cần đọc được.
  const untouched = [
    '401 Unauthorized',
    'Server returned 404 Not Found',
    'Connection refused',
    'Connection to tcp://10.0.0.5:554 failed: timed out',
  ];
  for (const message of untouched) {
    assert.equal(redactCredentials(message), message, `đã sửa nhầm: ${message}`);
  }
});

test('describeFailure giữ nguyên bốn phân loại đã biết, không lộ bí mật', () => {
  const url = 'rtsp://admin:matkhau@10.0.0.5/live';
  const classified: Array<[string, string]> = [
    [`${url}: 401 Unauthorized`, 'Sai tên đăng nhập hoặc mật khẩu camera.'],
    [`${url}: 404 Not Found`, 'Camera từ chối đường dẫn luồng. Kiểm tra lại phần channel/subtype trong địa chỉ.'],
    [`${url}: Connection refused`, 'Camera từ chối kết nối. Nhiều khả năng RTSP đang tắt hoặc sai cổng.'],
    [`${url}: Connection to tcp://10.0.0.5:554 timed out`, 'Không liên lạc được với camera. Kiểm tra địa chỉ IP, dây mạng và xem camera đã bật chưa.'],
  ];
  for (const [stderr, expected] of classified) {
    const message = describeFailure(stderr, 1);
    assert.equal(message, expected);
    assert.doesNotMatch(message, /matkhau/);
  }
});

test('giá trị đã biết bị gạch cả ở dạng thường lẫn dạng mã hoá URL', () => {
  const password = 'matkhau@dat';
  const redacted = redactCredentials(
    `onvif connect failed for user admin with ${encodeURIComponent(password)}`,
    ['admin', password],
  );
  assert.doesNotMatch(redacted, /matkhau%40dat/);
  assert.doesNotMatch(redacted, /matkhau@dat/);
  assert.doesNotMatch(redacted, /admin/);
});

test('giá trị quá ngắn không bị gạch, tránh phá chữ không liên quan', () => {
  assert.equal(redactCredentials('cổng 554 mở', ['554']), 'cổng 554 mở');
});

test('tham số đăng nhập trong query string cũng bị che', () => {
  assert.equal(
    redactCredentials('http://cam.local/cgi-bin/snap?user=admin&password=matkhau&ch=1'),
    'http://cam.local/cgi-bin/snap?user=***&password=***&ch=1',
  );
});

test('đăng nhập nằm trong path kiểu DVR/NVR cũng bị che', () => {
  // Địa chỉ camera hiển thị trên giao diện web (store.ts summarize) giữ path,
  // nên mật khẩu kiểu XMEye/Dahua OEM trong path không được lọt sang renderer.
  for (const address of [
    'rtsp://192.168.1.10:554/user=admin&password=matkhau&channel=1&stream=0.sdp',
    'rtsp://192.168.1.10:554/user=admin_password=matkhau_channel=1_stream=0.sdp',
    'rtsp://192.168.1.10/live;user=admin;pwd=matkhau',
  ]) {
    const redacted = redactCredentials(address);
    assert.doesNotMatch(redacted, /matkhau|admin/, redacted);
    assert.ok(redacted.startsWith('rtsp://192.168.1.10'), redacted);
  }
  assert.equal(
    redactCredentials('rtsp://10.0.0.5:554/Streaming/Channels/101'),
    'rtsp://10.0.0.5:554/Streaming/Channels/101',
  );
});

test('redactedErrorMessage lùi về chuỗi dự phòng thay vì in ra thứ lạ', () => {
  assert.equal(redactedErrorMessage({ nope: true }, 'lỗi khởi chạy'), 'lỗi khởi chạy');
  assert.equal(redactedErrorMessage(new Error('   '), 'lỗi khởi chạy'), '   ');
  assert.equal(
    redactedErrorMessage(new Error('spawn ffmpeg -i rtsp://admin:matkhau@10.0.0.5/live'), 'lỗi'),
    'spawn ffmpeg -i rtsp://***@10.0.0.5/live',
  );
});

test('nhiều URL trong một thông điệp đều được che', () => {
  const redacted = redactCredentials(
    'ffmpeg -i rtsp://a:matkhau1@1.1.1.1/s1 -i rtsps://c:matkhau2@2.2.2.2/s2',
  );
  assert.doesNotMatch(redacted, /matkhau1|matkhau2/);
  assert.match(redacted, /rtsp:\/\/\*\*\*@1\.1\.1\.1/);
  assert.match(redacted, /rtsps:\/\/\*\*\*@2\.2\.2\.2/);
});
