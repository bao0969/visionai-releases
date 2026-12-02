import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../lib/session.ts';
import {
  BODY_RETENTION_MS, closeKnownPeopleStoreForTests, decodeBodyEmbedding, decodeEmbedding, encodeBodyEmbedding, encodeEmbedding, MAX_BODY_EMBEDDINGS,
} from '../../../lib/known-people/store.ts';
import { GET, POST } from './route.ts';
import { DELETE, PATCH } from './[id]/route.ts';

const SESSION_SECRET = 'known-people-route-tests-secret-value';

function request(path: string, init: { method?: string; headers?: HeadersInit; body?: BodyInit } = {}, token?: string) {
  const headers = new Headers(init.headers);
  if (token) headers.set('cookie', `${SESSION_COOKIE}=${token}`);
  if (!headers.has('host')) headers.set('host', 'localhost');
  if (!headers.has('origin')) headers.set('origin', 'http://localhost');
  return new NextRequest(`http://localhost${path}`, { ...init, headers });
}

function unit(axis: number): number[] {
  const v = new Array(128).fill(0);
  v[axis] = 1;
  return v;
}

async function withStore(run: (token: string) => Promise<void>) {
  const saved = { secret: process.env.VISIONAI_SESSION_SECRET, db: process.env.VISIONAI_KNOWN_PEOPLE_DB };
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  process.env.VISIONAI_KNOWN_PEOPLE_DB = ':memory:';
  closeKnownPeopleStoreForTests();
  try {
    await run(await createSessionToken());
  } finally {
    closeKnownPeopleStoreForTests();
    for (const [key, value] of [['VISIONAI_SESSION_SECRET', saved.secret], ['VISIONAI_KNOWN_PEOPLE_DB', saved.db]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

test('every known-people method needs a session, and writes need the same origin', async () => {
  await withStore(async (token) => {
    const ctx = { params: Promise.resolve({ id: 'kp-00000000-0000-0000-0000-000000000000' }) };
    const unauthorized = await Promise.all([
      GET(request('/api/known-people')),
      POST(request('/api/known-people', { method: 'POST', body: '{}' })),
      PATCH(request('/api/known-people/x', { method: 'PATCH', body: '{}' }), ctx),
      DELETE(request('/api/known-people/x', { method: 'DELETE' }), ctx),
    ]);
    assert.deepEqual(unauthorized.map((r) => r.status), [401, 401, 401, 401]);
    assert.ok(unauthorized.every((r) => r.headers.get('cache-control')?.includes('no-store')));
    const crossSite = await POST(request('/api/known-people', { method: 'POST', body: '{}', headers: { origin: 'https://evil.example' } }, token));
    assert.equal(crossSite.status, 403);
  });
});

test('enrolment requires consent, a name and normalised 128-d samples; nothing else is stored', async () => {
  await withStore(async (token) => {
    const post = (body: unknown) => POST(request('/api/known-people', { method: 'POST', body: JSON.stringify(body) }, token));
    assert.equal((await post({ name: 'An', embeddings: [unit(0)] })).status, 400, 'no consent');
    assert.equal((await post({ name: ' ', consent: true, embeddings: [unit(0)] })).status, 400, 'no name');
    assert.equal((await post({ name: 'An', consent: true, embeddings: [] })).status, 400, 'no sample');
    assert.equal((await post({ name: 'An', consent: true, embeddings: [new Array(128).fill(3)] })).status, 400, 'not normalised');
    assert.equal((await post({ name: 'An', consent: true, embeddings: [unit(0).slice(0, 64)] })).status, 400, 'wrong size');

    const created = await post({ name: 'Trần An', consent: true, consentNote: 'đồng ý ngày 25/11', embeddings: [unit(0), unit(1)], photo: 'data:image/png;base64,AAAA' });
    assert.equal(created.status, 201);
    const { person } = await created.json() as { person: { id: string; name: string; embeddings: number } };
    assert.equal(person.name, 'Trần An');
    assert.equal(person.embeddings, 2, 'only the count is echoed back');

    const listed = await (await GET(request('/api/known-people', {}, token))).json() as { people: Array<Record<string, unknown> & { embeddings: number[][] }> };
    assert.equal(listed.people.length, 1);
    assert.deepEqual(Object.keys(listed.people[0]).sort(), ['bodyEmbeddings', 'consentAt', 'consentNote', 'createdAt', 'embeddings', 'id', 'name']);
    assert.deepEqual(listed.people[0].bodyEmbeddings, []);
    assert.deepEqual(listed.people[0].embeddings[1], unit(1));

    const ctx = { params: Promise.resolve({ id: person.id }) };
    const added = await PATCH(request(`/api/known-people/${person.id}`, { method: 'PATCH', body: JSON.stringify({ embeddings: [unit(2)] }) }, token), ctx);
    assert.equal((await added.json() as { samples: number }).samples, 3);
    const renamed = await PATCH(request(`/api/known-people/${person.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'An' }) }, token), ctx);
    assert.equal(renamed.status, 200);

    assert.equal((await DELETE(request(`/api/known-people/${person.id}`, { method: 'DELETE' }, token), ctx)).status, 200);
    const after = await (await GET(request('/api/known-people', {}, token))).json() as { people: unknown[] };
    assert.equal(after.people.length, 0);
    assert.equal((await DELETE(request(`/api/known-people/${person.id}`, { method: 'DELETE' }, token), ctx)).status, 404);
  });
});

test('embeddings round-trip through storage as float32', () => {
  const v = unit(5).map((x, i) => (i === 6 ? 0.1 : x));
  const n = Math.hypot(...v);
  const normalised = v.map((x) => x / n);
  const back = decodeEmbedding(encodeEmbedding(normalised));
  back.forEach((x, i) => assert.ok(Math.abs(x - normalised[i]) < 1e-6));
});

function body(axis: number): number[] {
  const v = new Array(512).fill(0);
  v[axis] = 1;
  return v;
}

test('body samples from an enrolment video are stored with their time, capped, and deleted with the person', async () => {
  await withStore(async (token) => {
    const post = (payload: unknown) => POST(request('/api/known-people', { method: 'POST', body: JSON.stringify(payload) }, token));
    assert.equal((await post({ name: 'An', consent: true, embeddings: [unit(0)], bodyEmbeddings: [body(0).slice(0, 128)] })).status, 400, 'wrong size');
    assert.equal((await post({ name: 'An', consent: true, embeddings: [unit(0)], bodyEmbeddings: [new Array(512).fill(1)] })).status, 400, 'not normalised');
    const tooMany = Array.from({ length: MAX_BODY_EMBEDDINGS + 1 }, (_, i) => body(i));
    assert.equal((await post({ name: 'An', consent: true, embeddings: [unit(0)], bodyEmbeddings: tooMany })).status, 400, 'too many');

    // 24 samples of 512 numbers fit in one request.
    const full = Array.from({ length: MAX_BODY_EMBEDDINGS }, (_, i) => body(i).map((x, j) => (j === 500 ? 0.0123 : x)));
    const created = await post({ name: 'An', consent: true, embeddings: [unit(0)], bodyEmbeddings: full });
    assert.equal(created.status, 201);
    const { person } = await created.json() as { person: { id: string; bodyEmbeddings: number } };
    assert.equal(person.bodyEmbeddings, MAX_BODY_EMBEDDINGS);

    const ctx = { params: Promise.resolve({ id: person.id }) };
    await new Promise((resolve) => setTimeout(resolve, 40)); // a later capture than the 24 above
    const added = await PATCH(request(`/api/known-people/${person.id}`, { method: 'PATCH', body: JSON.stringify({ bodyEmbeddings: [body(100)] }) }, token), ctx);
    assert.equal(added.status, 200, 'body-only update is allowed for an enrolled person');
    const empty = await PATCH(request(`/api/known-people/${person.id}`, { method: 'PATCH', body: JSON.stringify({ bodyEmbeddings: [] }) }, token), ctx);
    assert.equal(empty.status, 400);

    const listed = await (await GET(request('/api/known-people', {}, token))).json() as {
      people: Array<{ bodyEmbeddings: Array<{ embedding: number[]; capturedAt: string }> }>;
    };
    const bodies = listed.people[0].bodyEmbeddings;
    assert.equal(bodies.length, MAX_BODY_EMBEDDINGS, 'oldest dropped beyond the cap');
    assert.ok(bodies.every((b) => b.embedding.length === 512 && Number.isFinite(Date.parse(b.capturedAt))));
    assert.equal(bodies.at(-1)!.embedding[100], 1, 'newest kept');
    assert.ok(Date.now() - Date.parse(bodies[0].capturedAt) < BODY_RETENTION_MS);

    assert.equal((await DELETE(request(`/api/known-people/${person.id}`, { method: 'DELETE' }, token), ctx)).status, 200);
    const recreated = await post({ name: 'An', consent: true, embeddings: [unit(0)] });
    assert.equal(recreated.status, 201);
    const again = await (await GET(request('/api/known-people', {}, token))).json() as { people: Array<{ bodyEmbeddings: unknown[] }> };
    assert.deepEqual(again.people[0].bodyEmbeddings, [], 'no body sample survives its person');
  });
});

test('body embeddings round-trip as float32', () => {
  const v = body(3).map((x, i) => (i === 4 ? 0.2 : x));
  const n = Math.hypot(...v);
  const normalised = v.map((x) => x / n);
  decodeBodyEmbedding(encodeBodyEmbedding(normalised)).forEach((x, i) => assert.ok(Math.abs(x - normalised[i]) < 1e-6));
});
