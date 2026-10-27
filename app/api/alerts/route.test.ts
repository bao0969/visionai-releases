import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../lib/session.ts';
import { closeAlertHistoryStoreForTests } from '../../../lib/alert-history/store.ts';
import { DELETE, GET, POST } from './route.ts';
import { PATCH } from './[id]/route.ts';

const SESSION_SECRET = 'alert-history-route-tests-secret-value';

test('invalid JSON shapes and undeclared oversized feedback are rejected before persistence', async () => {
  const saved = process.env.VISIONAI_SESSION_SECRET;
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  try {
    const token = await createSessionToken();
    for (const body of ['null', '[]', '42']) {
      assert.equal((await POST(request('/api/alerts', { method: 'POST', body }, token))).status, 400);
      assert.equal((await PATCH(request('/api/alerts/a', { method: 'PATCH', body }, token), {
        params: Promise.resolve({ id: 'a' }),
      })).status, 400);
    }
    const body = JSON.stringify({ verdict: 'wrong', reasons: [], extra: 'x'.repeat(9_000) });
    for (const headers of [new Headers(), new Headers({ 'content-length': '1' })]) {
      const response = await PATCH(request('/api/alerts/a', { method: 'PATCH', body, headers }, token), {
        params: Promise.resolve({ id: 'a' }),
      });
      assert.equal(response.status, 413);
    }
  } finally {
    if (saved === undefined) delete process.env.VISIONAI_SESSION_SECRET;
    else process.env.VISIONAI_SESSION_SECRET = saved;
  }
});

type TestRequestInit = { method?: string; headers?: HeadersInit; body?: BodyInit };

function request(path: string, init: TestRequestInit = {}, token?: string) {
  const headers = new Headers(init.headers);
  if (token) headers.set('cookie', `${SESSION_COOKIE}=${token}`);
  // A real request carries both: the platform sets Host, and browsers send
  // Origin on every request whose method is not GET or HEAD, including
  // same-origin ones. NextRequest synthesizes neither from the URL, so they are
  // defaulted here and each test states only the thing it is actually about.
  // The cross-origin cases set their own.
  if (!headers.has('host')) headers.set('host', 'localhost');
  if (!headers.has('origin')) headers.set('origin', 'http://localhost');
  return new NextRequest(`http://localhost${path}`, { ...init, headers });
}

test('alert routes require authentication for every method', async () => {
  const unauthorized = await Promise.all([
    GET(request('/api/alerts')),
    POST(request('/api/alerts', { method: 'POST', body: '{}' })),
    PATCH(request('/api/alerts/alert-1', { method: 'PATCH', body: '{}' }), { params: Promise.resolve({ id: 'alert-1' }) }),
    DELETE(request('/api/alerts', { method: 'DELETE' })),
  ]);
  assert.deepEqual(unauthorized.map((response) => response.status), [401, 401, 401, 401]);
  assert.ok(unauthorized.every((response) => response.headers.get('cache-control')?.includes('no-store')));
});

test('alert routes insert, list, update feedback, and clear persisted alerts', async () => {
  const original = {
    sessionSecret: process.env.VISIONAI_SESSION_SECRET,
    filename: process.env.VISIONAI_ALERT_HISTORY_DB,
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
  };
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  process.env.VISIONAI_ALERT_HISTORY_DB = ':memory:';
  delete process.env.VERCEL;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  closeAlertHistoryStoreForTests();
  try {
    const token = await createSessionToken();
    const body = JSON.stringify({
      id: 'alert-1',
      label: 'Người vào vùng giám sát',
      level: 'danger',
      time: '04/09/2026 10:00:00',
      occurred_at: '2026-09-04T03:00:00.000Z',
      camera_id: 'camera-1',
      image: 'data:image/jpeg;base64,abc',
    });
    const inserted = await POST(request('/api/alerts', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    }, token));
    assert.equal(inserted.status, 200);
    const insertPayload = await inserted.json() as { stored: boolean };
    assert.equal(insertPayload.stored, true);

    const listed = await GET(request('/api/alerts?limit=50', {}, token));
    const listPayload = await listed.json() as { alerts: Array<{ id: string; feedback?: unknown }> };
    assert.deepEqual(listPayload.alerts.map((alert) => alert.id), ['alert-1']);

    const feedbackBody = JSON.stringify({ verdict: 'wrong', reasons: ['false_positive'] });
    const patched = await PATCH(request('/api/alerts/alert-1', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: feedbackBody,
    }, token), { params: Promise.resolve({ id: 'alert-1' }) });
    assert.equal(patched.status, 200);
    const patchPayload = await patched.json() as { alert: { feedback: unknown } };
    assert.deepEqual(patchPayload.alert.feedback, { verdict: 'wrong', reasons: ['false_positive'] });

    const cleared = await DELETE(request('/api/alerts', { method: 'DELETE' }, token));
    const clearPayload = await cleared.json() as { cleared: boolean };
    assert.equal(clearPayload.cleared, true);
    const empty = await GET(request('/api/alerts', {}, token));
    const emptyPayload = await empty.json() as { alerts: unknown[] };
    assert.deepEqual(emptyPayload.alerts, []);
  } finally {
    closeAlertHistoryStoreForTests();
    for (const [name, value] of Object.entries({
      VISIONAI_SESSION_SECRET: original.sessionSecret,
      VISIONAI_ALERT_HISTORY_DB: original.filename,
      VERCEL: original.vercel,
      TURSO_DATABASE_URL: original.url,
      TURSO_AUTH_TOKEN: original.token,
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('kho dữ liệu không cấu hình được trên Vercel trả 503 có lý do, không phải 500 trống', async () => {
  const original = {
    sessionSecret: process.env.VISIONAI_SESSION_SECRET,
    filename: process.env.VISIONAI_ALERT_HISTORY_DB,
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
  };
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  process.env.VISIONAI_ALERT_HISTORY_DB = ':memory:';
  // Đúng cấu hình đang chạy trên visionai-vn.vercel.app khi console báo 500:
  // là bản deploy Vercel nhưng không có thông tin Turso.
  process.env.VERCEL = '1';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  closeAlertHistoryStoreForTests();
  try {
    const token = await createSessionToken();

    const listed = await GET(request('/api/alerts?limit=50', {}, token));
    assert.equal(listed.status, 503);
    const payload = await listed.json() as { error?: string; reason?: string };
    assert.equal(payload.reason, 'store-unavailable');
    assert.match(payload.error ?? '', /TURSO_DATABASE_URL/);
    assert.ok(listed.headers.get('cache-control')?.includes('no-store'));

    const cleared = await DELETE(request('/api/alerts', { method: 'DELETE' }, token));
    assert.equal(cleared.status, 503);

    const stored = await POST(request('/api/alerts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'alert-503',
        label: 'Người vào vùng giám sát',
        level: 'danger',
        time: '14/09/2026 09:17:00',
        occurred_at: '2026-09-14T02:17:00.000Z',
      }),
    }, token));
    assert.equal(stored.status, 503);
  } finally {
    closeAlertHistoryStoreForTests();
    process.env.VISIONAI_SESSION_SECRET = original.sessionSecret;
    process.env.VISIONAI_ALERT_HISTORY_DB = original.filename;
    if (original.vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = original.vercel;
    if (original.url === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = original.url;
    if (original.token === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = original.token;
  }
});

test('kho dữ liệu hỏng tạm thời không khoá vĩnh viễn tiến trình', async () => {
  const original = {
    sessionSecret: process.env.VISIONAI_SESSION_SECRET,
    filename: process.env.VISIONAI_ALERT_HISTORY_DB,
    vercel: process.env.VERCEL,
  };
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  process.env.VISIONAI_ALERT_HISTORY_DB = ':memory:';
  process.env.VERCEL = '1';
  closeAlertHistoryStoreForTests();
  try {
    const token = await createSessionToken();
    // Lần đầu hỏng vì thiếu cấu hình.
    assert.equal((await GET(request('/api/alerts', {}, token))).status, 503);
    // Cấu hình được sửa (trên Vercel là redeploy; ở đây là đặt lại biến môi
    // trường). Nếu promise khởi tạo hỏng bị cache, lần gọi sau vẫn 503 mãi.
    delete process.env.VERCEL;
    const recovered = await GET(request('/api/alerts', {}, token));
    assert.equal(recovered.status, 200);
    assert.deepEqual((await recovered.json() as { alerts: unknown[] }).alerts, []);
  } finally {
    closeAlertHistoryStoreForTests();
    process.env.VISIONAI_SESSION_SECRET = original.sessionSecret;
    process.env.VISIONAI_ALERT_HISTORY_DB = original.filename;
    if (original.vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = original.vercel;
  }
});

test('a cross-site caller is refused before the session is even read', async () => {
  const previous = process.env.VISIONAI_SESSION_SECRET;
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  try {
    // A valid session is attached on purpose: the point is that holding one is
    // not enough when the request did not come from this site.
    const token = await createSessionToken();
    const crossSite = { origin: 'https://attacker.example' };

    const refused = await Promise.all([
      POST(request('/api/alerts', {
        method: 'POST', headers: { ...crossSite, 'content-type': 'application/json' }, body: '{}',
      }, token)),
      DELETE(request('/api/alerts', { method: 'DELETE', headers: crossSite }, token)),
      PATCH(
        request('/api/alerts/alert-1', {
          method: 'PATCH', headers: { ...crossSite, 'content-type': 'application/json' }, body: '{}',
        }, token),
        { params: Promise.resolve({ id: 'alert-1' }) },
      ),
    ]);

    assert.deepEqual(refused.map((response) => response.status), [403, 403, 403]);
  } finally {
    if (previous === undefined) delete process.env.VISIONAI_SESSION_SECRET;
    else process.env.VISIONAI_SESSION_SECRET = previous;
  }
});

test('a mutation arriving with no Origin at all is refused', async () => {
  const previous = process.env.VISIONAI_SESSION_SECRET;
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  try {
    // The shape of a cross-site form post: the browser sends the cookie policy's
    // business, not ours, and no Origin at all.
    const token = await createSessionToken();
    const headers = new Headers({
      'content-type': 'application/json',
      host: 'localhost',
      cookie: `${SESSION_COOKIE}=${token}`,
    });
    const response = await DELETE(new NextRequest('http://localhost/api/alerts', { method: 'DELETE', headers }));
    assert.equal(response.status, 403);
  } finally {
    if (previous === undefined) delete process.env.VISIONAI_SESSION_SECRET;
    else process.env.VISIONAI_SESSION_SECRET = previous;
  }
});
