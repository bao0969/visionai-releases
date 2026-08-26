import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTelegramCaption, telegramConfigured } from '../lib/notify.ts';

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
