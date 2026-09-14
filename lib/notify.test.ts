import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTelegramCaption,
  classifyTelegramFailure,
  describeTelegramFailure,
  sendTelegramAlert,
  telegramConfigured,
} from '../lib/notify.ts';

test('caption marks danger and warning levels distinctly', () => {
  const danger = buildTelegramCaption({ label: 'Dao', level: 'danger', time: '10:00:00 26/08/2026' });
  assert.match(danger, /NGUY HIỂM/);
  assert.match(danger, /Dao/);
  const warning = buildTelegramCaption({ label: 'Ngồi cầm điện thoại', level: 'warning', time: '10:00:00 26/08/2026' });
  assert.match(warning, /Cảnh báo/);
  assert.doesNotMatch(warning, /NGUY HIỂM/);
});

test('telegram is reported as unconfigured unless both env vars are set', () => {
  const original = { token: process.env.TELEGRAM_BOT_TOKEN, chat: process.env.TELEGRAM_CHAT_ID };
  try {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    assert.equal(telegramConfigured(), false);
    process.env.TELEGRAM_BOT_TOKEN = 'abc';
    assert.equal(telegramConfigured(), false);
    process.env.TELEGRAM_CHAT_ID = '123';
    assert.equal(telegramConfigured(), true);
  } finally {
    if (original.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = original.token;
    if (original.chat === undefined) delete process.env.TELEGRAM_CHAT_ID; else process.env.TELEGRAM_CHAT_ID = original.chat;
  }
});

// --- token bot không được đi ra ngoài, dù lỗi mang nguyên URL ---

const BOT_TOKEN = '123456789:AAExampleBotTokenValue_abcdef';

async function withTelegram(
  failure: unknown,
  run: (result: Awaited<ReturnType<typeof sendTelegramAlert>>, logs: string[]) => void,
) {
  const original = {
    token: process.env.TELEGRAM_BOT_TOKEN,
    chatId: process.env.TELEGRAM_CHAT_ID,
    fetch: globalThis.fetch,
    error: console.error,
  };
  const logs: string[] = [];
  process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN;
  process.env.TELEGRAM_CHAT_ID = '4242';
  globalThis.fetch = (async () => { throw failure; }) as typeof globalThis.fetch;
  console.error = (...args: unknown[]) => { logs.push(args.map((item) => JSON.stringify(item)).join(' ')); };
  try {
    run(await sendTelegramAlert({ label: 'Người lạ', level: 'danger', time: '09:17' }), logs);
  } finally {
    console.error = original.error;
    globalThis.fetch = original.fetch;
    if (original.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = original.token;
    if (original.chatId === undefined) delete process.env.TELEGRAM_CHAT_ID;
    else process.env.TELEGRAM_CHAT_ID = original.chatId;
  }
}

/** Đúng dạng undici dựng khi URL hỏng: nó nhắc lại cả URL, mà token là một đoạn
 * trong đường dẫn đó. */
const urlBearingError = () => {
  const error = new TypeError(
    `Failed to fetch https://api.telegram.org/bot${BOT_TOKEN}/sendMessage: connect ECONNREFUSED`,
  );
  return error;
};

test('lỗi mạng mang nguyên URL không đưa token ra browser', async () => {
  await withTelegram(urlBearingError(), (result, logs) => {
    const payload = JSON.stringify(result);
    assert.doesNotMatch(payload, /AAExampleBotTokenValue/, 'token lọt vào phản hồi trả cho browser');
    assert.doesNotMatch(payload, /api\.telegram\.org/, 'không trả lại nội dung của chính yêu cầu đã hỏng');
    // Ngữ nghĩa thất bại vẫn giữ nguyên: vẫn là không gửi được, và nói được vì sao.
    assert.equal(result.sent, false);
    assert.equal(result.reason, 'network');
    assert.equal(result.detail, 'Không kết nối được tới Telegram.');
    // Chẩn đoán phía máy chủ có, nhưng cũng đã được che.
    assert.equal(logs.length, 1);
    assert.doesNotMatch(logs[0], /AAExampleBotTokenValue/, 'token lọt vào log máy chủ');
    assert.match(logs[0], /ECONNREFUSED/, 'vẫn giữ được nguyên nhân thật để chẩn đoán');
  });
});

test('hết giờ chờ được phân loại riêng, không lẫn với lỗi mạng', async () => {
  const timeout = new Error('The operation was aborted due to timeout');
  timeout.name = 'TimeoutError';
  await withTelegram(timeout, (result) => {
    assert.equal(result.sent, false);
    assert.equal(result.reason, 'timeout');
    assert.equal(result.detail, 'Telegram không phản hồi kịp thời.');
  });
});

test('Telegram từ chối được phân loại là rejected, không phải lỗi mạng', async () => {
  const original = { token: process.env.TELEGRAM_BOT_TOKEN, chatId: process.env.TELEGRAM_CHAT_ID, fetch: globalThis.fetch, error: console.error };
  process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN;
  process.env.TELEGRAM_CHAT_ID = '4242';
  globalThis.fetch = (async () => new Response('{"ok":false}', { status: 401 })) as typeof globalThis.fetch;
  console.error = () => {};
  try {
    const result = await sendTelegramAlert({ label: 'Người lạ', level: 'warning', time: '09:17' });
    assert.equal(result.sent, false);
    assert.equal(result.reason, 'rejected');
    assert.match(result.detail ?? '', /token bot và chat id/);
    assert.doesNotMatch(JSON.stringify(result), /AAExampleBotTokenValue/);
  } finally {
    console.error = original.error;
    globalThis.fetch = original.fetch;
    if (original.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = original.token;
    if (original.chatId === undefined) delete process.env.TELEGRAM_CHAT_ID;
    else process.env.TELEGRAM_CHAT_ID = original.chatId;
  }
});

test('mọi lý do công khai đều là chuỗi cố định, không dựng từ lỗi', () => {
  const reasons = ['not-configured', 'timeout', 'network', 'rejected', 'invalid-image', 'unknown'] as const;
  for (const reason of reasons) {
    const text = describeTelegramFailure(reason);
    assert.ok(text.length > 0, `${reason} chưa có câu mô tả`);
    // Nhắc tới CHỮ "token" trong lời hướng dẫn là hữu ích; thứ bị cấm là GIÁ TRỊ
    // của nó, một URL, hay bất cứ chuỗi dài nào trông như bí mật.
    assert.doesNotMatch(text, /https?:|\/bot|[A-Za-z0-9_-]{20,}/, `${reason} nhắc tới chi tiết không nên công khai`);
  }
});

test('phân loại không đoán bừa khi gặp thứ lạ', () => {
  assert.equal(classifyTelegramFailure('chuỗi lạ'), 'unknown');
  assert.equal(classifyTelegramFailure(new Error('gì đó')), 'unknown');
});
