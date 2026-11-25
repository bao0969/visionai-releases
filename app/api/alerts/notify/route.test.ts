import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../../lib/session.ts';
import { closeSharedRateLimitStoreForTests } from '../../../../lib/http/shared-rate-limit-store.ts';
import { closeMessengerOutboxForTests } from '../../../../lib/messenger-outbox.ts';
import { formatAlertTime } from '../../../../electron/alert-time.ts';
import { POST, PUT } from './route.ts';

function notify(session: string, key: string, image?: string, event: { behavior?: string; level?: string; reminder?: boolean } = {}) {
  const body = JSON.stringify({ label: 'Cầm dao', level: 'danger', time: '08:00:00', image, ...event });
  return new NextRequest('http://localhost/api/alerts/notify', {
    method: 'POST',
    headers: new Headers({ host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)), cookie: `${SESSION_COOKIE}=${session}`, 'idempotency-key': key }),
    body,
  });
}

function retry(session: string) {
  return PUT(new NextRequest('http://localhost/api/alerts/notify', {
    method: 'PUT',
    headers: { host: 'localhost', origin: 'http://localhost', cookie: `${SESSION_COOKIE}=${session}` },
  }));
}

test('Telegram failures are not reported as success, and a retried alert is sent once', async () => {
  const keys = ['VISIONAI_SESSION_SECRET', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'VISIONAI_AUTH_DB', 'VERCEL', 'VISIONAI_ALERT_PROVIDER'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const realFetch = globalThis.fetch;
  process.env.VISIONAI_SESSION_SECRET = 'notify-route-test-session-secret-value';
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
  process.env.TELEGRAM_CHAT_ID = '1';
  process.env.VISIONAI_ALERT_PROVIDER = 'telegram';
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

test('the Zalo provider sends text only, treats rejection as failure, and never also sends Telegram', async (t) => {
  const settings = {
    TELEGRAM_BOT_TOKEN: 'telegram-test-value', TELEGRAM_CHAT_ID: '1',
    ZALO_BOT_TOKEN: 'zalo-test-value', ZALO_CHAT_ID: 'test.chat', VISIONAI_ALERT_PROVIDER: 'zalo',
    VISIONAI_SESSION_SECRET: 'notify-route-test-session-secret-value', VISIONAI_AUTH_DB: ':memory:',
    VERCEL: '',
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  closeSharedRateLimitStoreForTests();
  t.after(() => {
    closeSharedRateLimitStoreForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let accepted = false;
  const send = t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    assert.equal(url, 'https://bot-api.zaloplatforms.com/botzalo-test-value/sendMessage');
    assert.equal(options?.method, 'POST');
    assert.equal(options?.redirect, 'error');
    assert.deepEqual(JSON.parse(String(options?.body)), { chat_id: 'test.chat', text: 'VisionAI · 🚨 NGUY HIỂM: Cầm dao\n08:00:00' });
    return Response.json({ ok: accepted, description: 'diagnostic with zalo-test-value' });
  });
  const session = await createSessionToken();
  const sendAlert = () => POST(notify(session, 'evt_zalo', 'data:image/jpeg;base64,YQ=='));
  const rejected = await sendAlert();
  assert.equal(rejected.status, 424);
  assert.doesNotMatch(await rejected.text(), /zalo-test-value/);
  accepted = true;
  assert.equal((await sendAlert()).status, 200);
  const duplicate = await sendAlert();
  assert.equal((await duplicate.json() as { duplicate?: boolean }).duplicate, true);
  assert.equal(send.mock.callCount(), 2);
});

test('Messenger sends only text from the Page to the configured PSID and requires a send receipt', async (t) => {
  const settings = {
    TELEGRAM_BOT_TOKEN: 'telegram-test-value', TELEGRAM_CHAT_ID: '1',
    ZALO_BOT_TOKEN: 'zalo-test-value', ZALO_CHAT_ID: 'test.chat',
    VISIONAI_ALERT_PROVIDER: 'messenger', MESSENGER_PAGE_ID: '12345',
    MESSENGER_PAGE_ACCESS_TOKEN: 'messenger-example-placeholder', MESSENGER_RECIPIENT_PSID: '',
    VISIONAI_SESSION_SECRET: 'notify-route-test-session-secret-value', VISIONAI_AUTH_DB: ':memory:',
    VERCEL: '',
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  closeSharedRateLimitStoreForTests();
  t.after(() => {
    closeSharedRateLimitStoreForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  let metaReply = () => Response.json(
    { error: { code: 10, message: settings.MESSENGER_PAGE_ACCESS_TOKEN } }, { status: 400 },
  );
  const send = t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    assert.equal(url, 'https://graph.facebook.com/v27.0/12345/messages');
    assert.equal(options?.method, 'POST');
    assert.equal(options?.redirect, 'error');
    assert.equal(new Headers(options?.headers).get('authorization'), `Bearer ${settings.MESSENGER_PAGE_ACCESS_TOKEN}`);
    assert.deepEqual(JSON.parse(String(options?.body)), {
      messaging_type: 'UPDATE', recipient: { id: '67890' },
      message: { text: 'VisionAI · 🚨 NGUY HIỂM: Cầm dao\n08:00:00' },
    });
    return metaReply();
  });
  const session = await createSessionToken();
  const sendAlert = () => POST(notify(session, 'evt_messenger', 'data:image/jpeg;base64,YQ=='));
  assert.deepEqual(await (await sendAlert()).json(), { sent: false, reason: 'not-configured' });
  assert.equal(send.mock.callCount(), 0);

  process.env.MESSENGER_RECIPIENT_PSID = '67890';
  const rejected = await sendAlert();
  assert.equal(rejected.status, 424);
  const reply = await rejected.text();
  assert.match(reply, /24 giờ/);
  assert.doesNotMatch(reply, /messenger-example-placeholder/);

  metaReply = () => Response.json({ recipient_id: '67890' });
  assert.equal((await sendAlert()).status, 424);
  metaReply = () => Response.json({ recipient_id: '67890', message_id: 'm_test' });
  assert.deepEqual(await (await sendAlert()).json(), { sent: true });
  assert.deepEqual(await (await sendAlert()).json(), { sent: true, duplicate: true });
  assert.equal(send.mock.callCount(), 3);
});

test('desktop sends a private Messenger image for all three camera events and calls only for new danger incidents', async (t) => {
  const settings = {
    VISIONAI_DESKTOP_LOOPBACK: '1', VERCEL: '',
    VISIONAI_ALERT_PROVIDER: 'messenger', MESSENGER_PAGE_ID: '12345',
    MESSENGER_PAGE_ACCESS_TOKEN: 'messenger-example-placeholder', MESSENGER_RECIPIENT_PSID: '67890',
    VISIONAI_SESSION_SECRET: 'notify-route-test-session-secret-value', VISIONAI_AUTH_DB: ':memory:',
    TWILIO_ACCOUNT_SID: 'AC' + '1'.repeat(32), TWILIO_API_KEY_SID: 'SK' + '2'.repeat(32),
    TWILIO_API_KEY_SECRET: 'test-call-secret', VISIONAI_CALL_FROM: '+12025550100', VISIONAI_CALL_TO: '+12025550101',
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  closeSharedRateLimitStoreForTests();
  t.after(async () => {
    closeSharedRateLimitStoreForTests();
    await closeMessengerOutboxForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6XObcwAAAAASUVORK5CYII=';
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let imageAttempts = 0;
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url.startsWith('https://api.twilio.com/')) {
      assert.ok(options?.body instanceof URLSearchParams);
      assert.equal(options.body.get('To'), settings.VISIONAI_CALL_TO);
      calls.push(options.body.get('Twiml') ?? '');
      return Response.json({ sid: 'CA' + '3'.repeat(32), status: 'queued' }, { status: 201 });
    }
    assert.equal(url, 'https://graph.facebook.com/v27.0/12345/messages');
    assert.ok(options?.body instanceof FormData);
    assert.equal(options.body.get('recipient'), '{"id":"67890"}');
    assert.deepEqual(JSON.parse(String(options.body.get('message'))), { attachment: { type: 'image', payload: { is_reusable: false } } });
    assert.equal((options.body.get('filedata') as File).type, 'image/png');
    imageAttempts += 1;
    return imageAttempts === 1 ? Response.json({}, { status: 503 }) : Response.json({ recipient_id: '67890', message_id: 'test_image' });
  });
  const session = await createSessionToken();
  const fall = () => POST(notify(session, 'fall-photo', image, { behavior: 'falling', reminder: false }));
  const first = await fall();
  assert.equal(first.status, 202);
  assert.deepEqual(await first.json(), {
    sent: false, queued: true, reason: 'network', callStatus: 'queued',
    detail: 'Messenger hoặc kết nối đang gián đoạn. VisionAI đang chờ để tự gửi lại.',
  });
  assert.equal((await fall()).status, 202);
  assert.equal(imageAttempts, 1);
  now += 15_001;
  assert.deepEqual(await (await retry(session)).json(), {
    deliveries: [{ id: 'fall-photo', sent: true, queued: false, error: null }],
  });
  assert.deepEqual(await (await fall()).json(), { sent: true, duplicate: true });
  assert.equal((await POST(notify(session, 'knife-photo', image, { behavior: 'knife_holder', reminder: false }))).status, 200);
  assert.equal((await POST(notify(session, 'phone-photo', image, { behavior: 'sitting_phone', level: 'warning', reminder: false }))).status, 200);
  assert.equal((await POST(notify(session, 'knife-reminder', image, { behavior: 'knife_holder', reminder: true }))).status, 200);
  assert.equal((await POST(notify(session, 'phone-no-image', undefined, { behavior: 'sitting_phone', level: 'warning', reminder: false }))).status, 422);
  assert.equal(imageAttempts, 5);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /té ngã/);
  assert.match(calls[1], /cầm dao/);
});

test('desktop retains the exact photo across a restart and retries after the Messenger window reopens', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'visionai-messenger-test-'));
  const settings = {
    VISIONAI_DESKTOP_LOOPBACK: '1', VERCEL: '',
    VISIONAI_ALERT_PROVIDER: 'messenger', MESSENGER_PAGE_ID: '12345',
    MESSENGER_PAGE_ACCESS_TOKEN: 'messenger-example-placeholder', MESSENGER_RECIPIENT_PSID: '67890',
    VISIONAI_SESSION_SECRET: 'notify-route-test-session-secret-value', VISIONAI_AUTH_DB: join(directory, 'auth.db'),
    TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: '',
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  closeSharedRateLimitStoreForTests();
  t.after(async () => {
    closeSharedRateLimitStoreForTests();
    await closeMessengerOutboxForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  assert.equal(formatAlertTime(new Date('2026-11-25T17:04:05Z')), '26/11/2026 00:04:05 (UTC+7)');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let windowOpen = false;
  const originalPhoto = Buffer.from('photo with occurrence date');
  const image = `data:image/png;base64,${originalPhoto.toString('base64')}`;
  const send = t.mock.method(globalThis, 'fetch', async (_: string, options?: RequestInit) => {
    assert.ok(options?.body instanceof FormData);
    const file = options.body.get('filedata') as File;
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), originalPhoto);
    return windowOpen
      ? Response.json({ recipient_id: '67890', message_id: 'test_image' })
      : Response.json({ error: { code: 10, error_subcode: 2018278 } }, { status: 400 });
  });
  const session = await createSessionToken();
  const post = () => POST(notify(session, 'phone-window', image, { behavior: 'sitting_phone', level: 'warning', reminder: false }));
  const parked = await post();
  assert.equal(parked.status, 202);
  assert.match((await parked.json() as { detail: string }).detail, /24 giờ/);
  await closeMessengerOutboxForTests();
  assert.equal((await retry(session)).status, 200);
  assert.equal(send.mock.callCount(), 1, 'does not send again before the recheck delay');
  now += 120_001;
  assert.equal((await retry(session)).status, 200);
  assert.equal(send.mock.callCount(), 2);
  windowOpen = true;
  now += 120_001;
  assert.deepEqual(await (await retry(session)).json(), {
    deliveries: [{ id: 'phone-window', sent: true, queued: false, error: null }],
  });
  assert.deepEqual(await (await post()).json(), { sent: true, duplicate: true });
  assert.equal((await retry(session)).status, 200);
  assert.equal(send.mock.callCount(), 3, 'keeps the delivery acknowledged by Meta from being sent again');
});
