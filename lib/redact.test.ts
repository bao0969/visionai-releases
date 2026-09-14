import assert from 'node:assert/strict';
import test from 'node:test';
import { redactedErrorMessage, redactSecrets } from './redact.ts';

test('token Telegram trong đường dẫn không lọt ra ngoài', () => {
  const token = '123456789:AAExampleBotTokenValue_abcdef';
  const message = `request to https://api.telegram.org/bot${token}/sendPhoto failed`;

  const redacted = redactSecrets(message, [token]);
  assert.doesNotMatch(redacted, /AAExampleBotTokenValue/);
  // Vẫn đọc được là gọi tới đâu và hỏng ở bước nào.
  assert.match(redacted, /api\.telegram\.org/);
  assert.match(redacted, /sendPhoto/);
});

test('mẫu /bot<id>:<token>/ bị che ngay cả khi không biết trước giá trị', () => {
  const redacted = redactSecrets(
    'fetch failed: https://api.telegram.org/bot987654321:ZZsecretvalue-1/sendMessage',
  );
  assert.doesNotMatch(redacted, /ZZsecretvalue/);
  assert.match(redacted, /\/bot\*\*\*\/sendMessage/);
});

test('userinfo trong URL và tham số bí mật trong query đều bị che', () => {
  assert.equal(
    redactSecrets('connect rtsp://admin:hunter2@10.0.0.5:554/live'),
    'connect rtsp://***@10.0.0.5:554/live',
  );
  assert.equal(
    redactSecrets('GET https://host/api?user=admin&access_token=abcdef123456&page=2'),
    'GET https://host/api?user=admin&access_token=***&page=2',
  );
});

test('giá trị quá ngắn không bị gạch bỏ, tránh phá hỏng chữ không liên quan', () => {
  // Một chat id ngắn mà đem thay thế thẳng sẽ xoá cả những chỗ trùng ngẫu nhiên.
  assert.equal(redactSecrets('mã lỗi 429 cho chat 429', ['429']), 'mã lỗi 429 cho chat 429');
});

test('văn bản không chứa bí mật thì giữ nguyên', () => {
  assert.equal(redactSecrets('Telegram trả về 500 cho sendMessage.'), 'Telegram trả về 500 cho sendMessage.');
});

test('redactedErrorMessage lùi về chuỗi dự phòng khi không phải Error', () => {
  assert.equal(redactedErrorMessage('chuỗi lạ', 'lỗi mạng'), 'lỗi mạng');
  assert.equal(redactedErrorMessage(new Error(''), 'lỗi mạng'), 'lỗi mạng');
  assert.equal(
    redactedErrorMessage(new Error('fetch failed to https://api.telegram.org/bot1:SECRETTOKEN/x'), 'lỗi mạng'),
    'fetch failed to https://api.telegram.org/bot***/x',
  );
});
