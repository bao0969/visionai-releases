import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../../lib/session.ts';
import { closeCandidateStoreForTests } from '../../../../lib/ai-review/candidate-store.ts';
import type { CandidateSample } from '../../../../lib/ai-review/candidate.ts';
import { GET, POST } from './route.ts';
import { PATCH } from './[id]/route.ts';
import { GET as EXPORT } from '../export/route.ts';

const SESSION_SECRET = 'ai-review-route-tests-secret-value';

type TestRequestInit = { method?: string; headers?: HeadersInit; body?: BodyInit };

function request(path: string, init: TestRequestInit = {}, token?: string) {
  const headers = new Headers(init.headers);
  if (token) headers.set('cookie', `${SESSION_COOKIE}=${token}`);
  // A real request carries both: the platform sets Host, and browsers send
  // Origin on every request whose method is not GET or HEAD. NextRequest
  // synthesizes neither, so they are defaulted here and each test states only
  // the thing it is about. The cross-origin cases set their own.
  if (!headers.has('host')) headers.set('host', 'localhost');
  if (!headers.has('origin')) headers.set('origin', 'http://localhost');
  return new NextRequest(`http://localhost${path}`, { ...init, headers });
}

function candidateBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    id: 'candidate-1',
    source: { cameraId: 'camera-1', sourceType: 'rtsp', capturedAt: '2026-09-18T07:59:59.000Z' },
    prediction: { model: 'knife', modelVersion: 'knife@sha256:abcd', label: 'knife', confidence: 0.54, threshold: 0.45 },
    hardExampleReasons: ['near_threshold'],
    priority: 3,
    evidence: { thumbnail: 'data:image/jpeg;base64,abc' },
    environment: { frameWidth: 1280, frameHeight: 720, trackId: 4 },
    ...overrides,
  });
}

const json = { 'content-type': 'application/json' };

async function withSession(run: (token: string) => Promise<void>) {
  const original = {
    secret: process.env.VISIONAI_SESSION_SECRET,
    filename: process.env.VISIONAI_AI_REVIEW_DB,
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
  };
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  process.env.VISIONAI_AI_REVIEW_DB = ':memory:';
  delete process.env.VERCEL;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  closeCandidateStoreForTests();
  try {
    await run(await createSessionToken());
  } finally {
    closeCandidateStoreForTests();
    if (original.secret === undefined) delete process.env.VISIONAI_SESSION_SECRET;
    else process.env.VISIONAI_SESSION_SECRET = original.secret;
    if (original.filename === undefined) delete process.env.VISIONAI_AI_REVIEW_DB;
    else process.env.VISIONAI_AI_REVIEW_DB = original.filename;
    if (original.vercel !== undefined) process.env.VERCEL = original.vercel;
    if (original.url !== undefined) process.env.TURSO_DATABASE_URL = original.url;
    if (original.token !== undefined) process.env.TURSO_AUTH_TOKEN = original.token;
  }
}

test('every ai-review route requires authentication', async () => {
  const unauthorized = await Promise.all([
    GET(request('/api/ai-review/candidates')),
    POST(request('/api/ai-review/candidates', { method: 'POST', headers: json, body: candidateBody() })),
    PATCH(
      request('/api/ai-review/candidates/candidate-1', { method: 'PATCH', headers: json, body: '{"status":"accepted"}' }),
      { params: Promise.resolve({ id: 'candidate-1' }) },
    ),
    EXPORT(request('/api/ai-review/export')),
  ]);
  assert.deepEqual(unauthorized.map((response) => response.status), [401, 401, 401, 401]);
  assert.ok(unauthorized.every((response) => response.headers.get('cache-control')?.includes('no-store')));
});

test('mutating routes reject a cross-origin caller before checking the session', async () => {
  const foreign = { origin: 'https://attacker.example', host: 'localhost' };
  const created = await POST(request('/api/ai-review/candidates', {
    method: 'POST', headers: { ...json, ...foreign }, body: candidateBody(),
  }));
  const patched = await PATCH(request('/api/ai-review/candidates/candidate-1', {
    method: 'PATCH', headers: { ...json, ...foreign }, body: '{"status":"accepted"}',
  }), { params: Promise.resolve({ id: 'candidate-1' }) });
  assert.equal(created.status, 403);
  assert.equal(patched.status, 403);
  // The rejection says nothing about whether the route or the row exists.
  assert.deepEqual(await created.json(), await patched.json());
});

test('a subdomain-suffix origin is not the same origin', async () => {
  const response = await POST(request('/api/ai-review/candidates', {
    method: 'POST',
    headers: { ...json, origin: 'https://localhost.attacker.example', host: 'localhost' },
    body: candidateBody(),
  }));
  assert.equal(response.status, 403);
});

test('a candidate is created pending, and a client cannot make it anything else', async () => {
  await withSession(async (token) => {
    const created = await POST(request('/api/ai-review/candidates', {
      method: 'POST',
      headers: json,
      // A client that could post a pre-reviewed sample could write its own
      // ground truth.
      body: candidateBody({
        review: { status: 'accepted', correctedLabel: 'phone', reviewedAt: '2026-09-18T08:05:00.000Z' },
      }),
    }, token));
    assert.equal(created.status, 200);
    const payload = await created.json() as { stored: boolean; candidate: CandidateSample };
    assert.equal(payload.stored, true);
    assert.equal(payload.candidate.review.status, 'pending');
    assert.equal(payload.candidate.review.correctedLabel, undefined);
    assert.equal(payload.candidate.review.reviewedAt, undefined);
  });
});

test('a client cannot certify that a sample was anonymised', async () => {
  await withSession(async (token) => {
    const created = await POST(request('/api/ai-review/candidates', {
      method: 'POST', headers: json,
      body: candidateBody({ privacy: { audioIncluded: true, anonymized: true } }),
    }, token));
    const payload = await created.json() as { candidate: CandidateSample };
    assert.equal(payload.candidate.privacy.anonymized, false);
    assert.equal(payload.candidate.privacy.audioIncluded, false);
  });
});

test('an invalid body is refused without touching the store', async () => {
  await withSession(async (token) => {
    const cases: Array<[string, BodyInit]> = [
      ['not json', 'this is not json'],
      ['no id', candidateBody({ id: '' })],
      ['no reasons', candidateBody({ hardExampleReasons: [] })],
      ['unknown reason', candidateBody({ hardExampleReasons: ['looks_suspicious'] })],
      ['confidence out of range', candidateBody({
        prediction: { model: 'knife', modelVersion: 'v', label: 'knife', confidence: 4, threshold: 0.45 },
      })],
      ['no label', candidateBody({
        prediction: { model: 'knife', modelVersion: 'v', label: '', confidence: 0.5, threshold: 0.45 },
      })],
      ['captured at is not a date', candidateBody({
        source: { cameraId: 'camera-1', sourceType: 'rtsp', capturedAt: 'yesterday' },
      })],
    ];
    for (const [name, body] of cases) {
      const response = await POST(request('/api/ai-review/candidates', { method: 'POST', headers: json, body }, token));
      assert.equal(response.status, 400, `${name} was accepted`);
    }
    const listed = await GET(request('/api/ai-review/candidates', {}, token));
    const payload = await listed.json() as { candidates: CandidateSample[] };
    assert.deepEqual(payload.candidates, []);
  });
});

test('an oversized body is refused before it is parsed', async () => {
  await withSession(async (token) => {
    const response = await POST(request('/api/ai-review/candidates', {
      method: 'POST',
      headers: { ...json, 'content-length': String(8 * 1024 * 1024) },
      body: candidateBody(),
    }, token));
    assert.equal(response.status, 413);
  });
});

test('a missing model version is recorded as unknown rather than invented', async () => {
  await withSession(async (token) => {
    const created = await POST(request('/api/ai-review/candidates', {
      method: 'POST', headers: json,
      body: candidateBody({
        prediction: { model: 'knife', modelVersion: '', label: 'knife', confidence: 0.54, threshold: 0.45 },
      }),
    }, token));
    const payload = await created.json() as { candidate: CandidateSample };
    assert.equal(payload.candidate.prediction.modelVersion, 'unknown');
  });
});

test('a reviewer may accept, reject with a correction, or ignore', async () => {
  await withSession(async (token) => {
    for (const [id, body, expected] of [
      ['a', '{"status":"accepted"}', 'accepted'],
      ['b', '{"status":"rejected","correctedLabel":"phone"}', 'rejected'],
      ['c', '{"status":"ignored"}', 'ignored'],
    ] as const) {
      await POST(request('/api/ai-review/candidates', {
        method: 'POST', headers: json, body: candidateBody({ id }),
      }, token));
      const patched = await PATCH(request(`/api/ai-review/candidates/${id}`, {
        method: 'PATCH', headers: json, body,
      }, token), { params: Promise.resolve({ id }) });
      assert.equal(patched.status, 200, `${id} was not reviewed`);
      const payload = await patched.json() as { candidate: CandidateSample };
      assert.equal(payload.candidate.review.status, expected);
      assert.ok(payload.candidate.review.reviewedAt, 'a ruling must record when it was made');
    }
  });
});

test('a reviewer may not set pending, or supply an unknown status', async () => {
  await withSession(async (token) => {
    await POST(request('/api/ai-review/candidates', { method: 'POST', headers: json, body: candidateBody() }, token));
    for (const body of ['{"status":"pending"}', '{"status":"trained"}', '{}', 'nonsense']) {
      const response = await PATCH(request('/api/ai-review/candidates/candidate-1', {
        method: 'PATCH', headers: json, body,
      }, token), { params: Promise.resolve({ id: 'candidate-1' }) });
      assert.equal(response.status, 400, `${body} was accepted`);
    }
  });
});

test('an invalid corrected label is refused with the reason the domain gave', async () => {
  await withSession(async (token) => {
    await POST(request('/api/ai-review/candidates', { method: 'POST', headers: json, body: candidateBody() }, token));
    // A correction on an acceptance, and a "correction" that repeats the
    // prediction: both would put a label on a sample nobody labelled.
    for (const body of [
      '{"status":"accepted","correctedLabel":"phone"}',
      '{"status":"rejected","correctedLabel":"knife"}',
      '{"status":"ignored","correctedLabel":"phone"}',
    ]) {
      const response = await PATCH(request('/api/ai-review/candidates/candidate-1', {
        method: 'PATCH', headers: json, body,
      }, token), { params: Promise.resolve({ id: 'candidate-1' }) });
      assert.equal(response.status, 400, `${body} was accepted`);
    }
  });
});

test('reviewing a candidate that does not exist is a 404, not a new row', async () => {
  await withSession(async (token) => {
    const response = await PATCH(request('/api/ai-review/candidates/missing', {
      method: 'PATCH', headers: json, body: '{"status":"accepted"}',
    }, token), { params: Promise.resolve({ id: 'missing' }) });
    assert.equal(response.status, 404);
  });
});

test('the export contains reviewed rows only', async () => {
  await withSession(async (token) => {
    await POST(request('/api/ai-review/candidates', {
      method: 'POST', headers: json, body: candidateBody({ id: 'reviewed' }),
    }, token));
    await POST(request('/api/ai-review/candidates', {
      method: 'POST', headers: json, body: candidateBody({ id: 'untouched' }),
    }, token));
    await PATCH(request('/api/ai-review/candidates/reviewed', {
      method: 'PATCH', headers: json, body: '{"status":"accepted"}',
    }, token), { params: Promise.resolve({ id: 'reviewed' }) });

    const exported = await EXPORT(request('/api/ai-review/export', {}, token));
    assert.equal(exported.status, 200);
    assert.ok(exported.headers.get('cache-control')?.includes('no-store'));
    assert.equal(exported.headers.get('x-export-count'), '1');
    const lines = (await exported.text()).trim().split('\n').filter(Boolean);
    assert.equal(lines.length, 1);
    const row = JSON.parse(lines[0]) as { candidateId: string; groundTruth: { label: string } };
    assert.equal(row.candidateId, 'reviewed');
    assert.equal(row.groundTruth.label, 'knife');
    assert.ok(!exported.headers.get('content-type')?.includes('text/html'));
  });
});

test('the export is empty while nothing has been reviewed', async () => {
  await withSession(async (token) => {
    await POST(request('/api/ai-review/candidates', { method: 'POST', headers: json, body: candidateBody() }, token));
    const exported = await EXPORT(request('/api/ai-review/export', {}, token));
    assert.equal(await exported.text(), '');
    assert.equal(exported.headers.get('x-export-count'), '0');
  });
});

test('reads answer no-store so a queue is never served from cache', async () => {
  await withSession(async (token) => {
    const listed = await GET(request('/api/ai-review/candidates', {}, token));
    assert.equal(listed.status, 200);
    assert.ok(listed.headers.get('cache-control')?.includes('no-store'));
    const payload = await listed.json() as { counts: Record<string, number> };
    assert.deepEqual(payload.counts, { pending: 0, accepted: 0, rejected: 0, ignored: 0 });
  });
});
