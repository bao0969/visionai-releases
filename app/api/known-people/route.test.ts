import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../lib/session.ts';
import { closeKnownPeopleStoreForTests, decodeEmbedding, encodeEmbedding } from '../../../lib/known-people/store.ts';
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
    assert.deepEqual(Object.keys(listed.people[0]).sort(), ['consentAt', 'consentNote', 'createdAt', 'embeddings', 'id', 'name']);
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
