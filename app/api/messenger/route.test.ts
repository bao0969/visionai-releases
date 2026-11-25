import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../lib/session.ts';
import { closeSharedRateLimitStoreForTests } from '../../../lib/http/shared-rate-limit-store.ts';
import { closeMessengerStoreForTests, extractPairingCode, newPairingCode, readMessengerLink } from '../../../lib/messenger/store.ts';
import { DELETE, GET, POST } from './route.ts';
import { GET as VERIFY, POST as WEBHOOK } from './webhook/route.ts';

const ENV_KEYS = ['VISIONAI_SESSION_SECRET', 'VISIONAI_MESSENGER_DB', 'VISIONAI_AUTH_DB', 'MESSENGER_PAGE_ACCESS_TOKEN',
  'MESSENGER_RECIPIENT_ID', 'MESSENGER_APP_SECRET', 'MESSENGER_VERIFY_TOKEN', 'VERCEL'];

async function withEnv(run: (session: string, sent: { body: string; auth: string | null }[]) => Promise<void>) {
  const previous = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  Object.assign(process.env, {
    VISIONAI_SESSION_SECRET: 'messenger-route-test-session-secret', VISIONAI_MESSENGER_DB: ':memory:', VISIONAI_AUTH_DB: ':memory:',
    MESSENGER_PAGE_ACCESS_TOKEN: 'page-token', MESSENGER_APP_SECRET: 'app-secret', MESSENGER_VERIFY_TOKEN: 'verify-me',
  });
  delete process.env.MESSENGER_RECIPIENT_ID;
  delete process.env.VERCEL;
  closeMessengerStoreForTests();
  closeSharedRateLimitStoreForTests();
  const sent: { body: string; auth: string | null }[] = [];
  globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
    sent.push({ body: typeof init?.body === 'string' ? init.body : '', auth: new Headers(init?.headers).get('authorization') });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    await run(await createSessionToken(), sent);
  } finally {
    globalThis.fetch = realFetch;
    closeMessengerStoreForTests();
    closeSharedRateLimitStoreForTests();
    for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

function api(method: string, session?: string, body?: unknown) {
  const headers = new Headers({ host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' });
  if (session) headers.set('cookie', `${SESSION_COOKIE}=${session}`);
  return new NextRequest('http://localhost/api/messenger', { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

function hook(payload: unknown, secret = 'app-secret') {
  const raw = JSON.stringify(payload);
  const signature = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  return new NextRequest('http://localhost/api/messenger/webhook', {
    method: 'POST', headers: new Headers({ host: 'localhost', 'content-type': 'application/json', 'x-hub-signature-256': signature }), body: raw,
  });
}

const message = (psid: string, text: string, timestamp = Date.now()) => ({
  object: 'page', entry: [{ messaging: [{ sender: { id: psid }, timestamp, message: { text } }] }],
});

test('pairing codes are long, unambiguous and found in sloppy messages', () => {
  const code = newPairingCode();
  assert.match(code, /^VS-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(extractPairingCode(`  mã của tôi: ${code.toLowerCase().replace(/-/g, ' ')} nhé`), code);
  assert.equal(extractPairingCode('xin chào'), null);
});

test('the webhook handshake echoes the challenge only for the right verify token', async () => {
  await withEnv(async () => {
    const url = (token: string) => new NextRequest(`http://localhost/api/messenger/webhook?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=12345`);
    const ok = await VERIFY(url('verify-me'));
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), '12345');
    assert.equal((await VERIFY(url('wrong'))).status, 403);
  });
});

test('only a correctly signed message with the dashboard code pairs, and replies to that person', async () => {
  await withEnv(async (session, sent) => {
    assert.equal((await GET(api('GET'))).status, 401);
    assert.equal((await POST(api('POST', undefined, { action: 'pair' }))).status, 401);
    const before = await (await GET(api('GET', session))).json() as { paired: boolean; token: boolean; webhook: boolean };
    assert.deepEqual([before.paired, before.token, before.webhook], [false, true, true]);

    const { code } = await (await POST(api('POST', session, { action: 'pair' }))).json() as { code: string };
    // Forged signature: rejected, nothing stored.
    assert.equal((await WEBHOOK(hook(message('111111', code), 'not-the-secret'))).status, 403);
    // A stranger guessing: counted, not paired.
    assert.equal((await WEBHOOK(hook(message('222222', 'VS-AAAA-BBBB')))).status, 200);
    assert.equal((await readMessengerLink()).recipientPsid, null);
    // The owner sends the code.
    assert.equal((await WEBHOOK(hook(message('333333', `ma ${code}`)))).status, 200);
    const link = await readMessengerLink();
    assert.equal(link.recipientPsid, '333333');
    assert.equal(link.pairingExpiresAt, null, 'the code is used up');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].auth, 'Bearer page-token');
    const reply = JSON.parse(sent[0].body) as { recipient: { id: string }; messaging_type: string };
    assert.deepEqual([reply.recipient.id, reply.messaging_type], ['333333', 'RESPONSE']);

    const status = await (await GET(api('GET', session))).json() as { paired: boolean; windowEndsAt: string; recipientFrom: string };
    assert.equal(status.paired, true);
    assert.equal(status.recipientFrom, 'pairing');
    assert.ok(Date.parse(status.windowEndsAt) > Date.now() + 23 * 3600_000);
    assert.ok(!JSON.stringify(status).includes('333333'), 'the PSID is not sent to the browser');

    // Reusing the code later, from someone else, does nothing.
    await WEBHOOK(hook(message('444444', code)));
    assert.equal((await readMessengerLink()).recipientPsid, '333333');

    const test = await POST(api('POST', session, { action: 'test' }));
    assert.equal(test.status, 200);
    assert.equal((JSON.parse(sent.at(-1)!.body) as { recipient: { id: string } }).recipient.id, '333333');

    assert.equal((await DELETE(api('DELETE', session))).status, 200);
    assert.equal((await readMessengerLink()).recipientPsid, null);
  });
});

test('without the app secret the webhook refuses everything', async () => {
  await withEnv(async () => {
    delete process.env.MESSENGER_APP_SECRET;
    assert.equal((await WEBHOOK(hook(message('333333', 'x')))).status, 503);
  });
});
