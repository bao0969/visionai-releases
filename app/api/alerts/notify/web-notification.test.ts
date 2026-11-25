import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../../lib/session.ts';
import { closeSharedRateLimitStoreForTests } from '../../../../lib/http/shared-rate-limit-store.ts';
import { POST } from './web-notification.ts';

function notify(session: string, key: string) {
  const body = JSON.stringify({ label: 'Cầm dao', level: 'danger', time: '08:00:00' });
  return new NextRequest('http://localhost/api/alerts/notify', {
    method: 'POST',
    headers: new Headers({ host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)), cookie: `${SESSION_COOKIE}=${session}`, 'idempotency-key': key }),
    body,
  });
}

test('Telegram failures are not reported as success, and a retried alert is sent once', async () => {
  const keys = ['VISIONAI_SESSION_SECRET', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'VISIONAI_AUTH_DB', 'VERCEL'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const realFetch = globalThis.fetch;
  process.env.VISIONAI_SESSION_SECRET = 'notify-route-test-session-secret-value';
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
  process.env.TELEGRAM_CHAT_ID = '1';
  process.env.VISIONAI_AUTH_DB = ':memory:';
  delete process.env.VERCEL;
  closeSharedRateLimitStoreForTests();
  let telegramUp = false;
  let sent = 0;
  globalThis.fetch = (async () => {
    if (!telegramUp) throw new TypeError('fetch failed');
    sent += 1;
    return new Response('{"ok":true}', { status: 200 });
  }) as typeof fetch;
  try {
    const session = await createSessionToken();
    const down = await POST(notify(session, 'evt_a'));
    assert.equal(down.status, 503, 'a network failure is retryable, not 200');
    assert.equal((await down.json() as { sent: boolean }).sent, false);
    telegramUp = true;
    const retried = await POST(notify(session, 'evt_a'));
    assert.equal(retried.status, 200);
    const again = await POST(notify(session, 'evt_a'));
    assert.equal(again.status, 200);
    assert.equal((await again.json() as { duplicate?: boolean }).duplicate, true);
    assert.equal(sent, 1, 'the browser retry with the same key did not send a second message');
    await POST(notify(session, 'evt_b'));
    assert.equal(sent, 2, 'another alert is sent');
  } finally {
    globalThis.fetch = realFetch;
    closeSharedRateLimitStoreForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('Messenger and Telegram both receive who, where and when; a Messenger retry does not resend Telegram', async () => {
  const keys = ['VISIONAI_SESSION_SECRET', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'MESSENGER_PAGE_ACCESS_TOKEN',
    'MESSENGER_RECIPIENT_ID', 'VISIONAI_AUTH_DB', 'VERCEL'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const realFetch = globalThis.fetch;
  Object.assign(process.env, {
    VISIONAI_SESSION_SECRET: 'notify-route-test-session-secret-value', TELEGRAM_BOT_TOKEN: 'tg-token', TELEGRAM_CHAT_ID: '1',
    MESSENGER_PAGE_ACCESS_TOKEN: 'page-token-secret', MESSENGER_RECIPIENT_ID: '987', VISIONAI_AUTH_DB: ':memory:',
  });
  delete process.env.VERCEL;
  closeSharedRateLimitStoreForTests();
  const calls: { url: string; auth: string | null; body: string }[] = [];
  let messengerUp = false;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    calls.push({ url: href, auth: new Headers(init?.headers).get('authorization'), body: typeof init?.body === 'string' ? init.body : '' });
    if (href.includes('graph.facebook.com') && !messengerUp) {
      return new Response(JSON.stringify({ error: { code: 10, error_subcode: 2018278 } }), { status: 400 });
    }
    return new Response('{"ok":true}', { status: 200 });
  }) as typeof fetch;
  try {
    const session = await createSessionToken();
    const body = JSON.stringify({ label: 'Nguy hiểm: đang cầm dao', level: 'danger', time: '08:15:30 25/11/2026',
      person: 'Trần An (nhận qua khuôn mặt)', camera: 'Phòng khách' });
    const make = () => new NextRequest('http://localhost/api/alerts/notify', {
      method: 'POST',
      headers: new Headers({ host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)), cookie: `${SESSION_COOKIE}=${session}`, 'idempotency-key': 'evt_who' }),
      body,
    });
    const first = await POST(make());
    assert.equal(first.status, 424, 'outside the 24 h window is not retried blindly');
    const payload = await first.json() as { reason: string; channels: Record<string, { sent: boolean }> };
    assert.equal(payload.reason, 'window-closed');
    assert.equal(payload.channels.telegram.sent, true);

    const messenger = calls.find((c) => c.url.includes('graph.facebook.com'))!;
    assert.ok(!messenger.url.includes('page-token-secret'), 'the page token never goes in the URL');
    assert.equal(messenger.auth, 'Bearer page-token-secret');
    const text = (JSON.parse(messenger.body) as { message: { text: string } }).message.text;
    assert.match(text, /Người: Trần An \(nhận qua khuôn mặt\)/);
    assert.match(text, /Camera: Phòng khách/);
    assert.match(text, /Thời gian: 08:15:30 25\/11\/2026/);
    const telegram = calls.find((c) => c.url.includes('api.telegram.org'))!;
    assert.match((JSON.parse(telegram.body) as { text: string }).text, /Người: Trần An/);

    messengerUp = true;
    const before = calls.filter((c) => c.url.includes('api.telegram.org')).length;
    const retry = await POST(make());
    assert.equal(retry.status, 200);
    assert.equal(calls.filter((c) => c.url.includes('api.telegram.org')).length, before, 'Telegram is not sent twice');
  } finally {
    globalThis.fetch = realFetch;
    closeSharedRateLimitStoreForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
