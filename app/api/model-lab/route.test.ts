import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { setTursoClientFactoryForTests } from '../../../lib/db/adapter.ts';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../lib/session.ts';
import {
  closeModelLabStoreForTests,
  saveCandidate,
  saveTrainingJob,
} from '../../../lib/ai-review/model-lab-store.ts';
import {
  advanceCandidate,
  createTrainingJob,
  registerCandidate,
  type ModelCandidate,
} from '../../../lib/ai-review/candidate-registry.ts';
import { closeCandidateStoreForTests } from '../../../lib/ai-review/candidate-store.ts';
import { GET } from './route.ts';
import { PATCH } from './candidates/[id]/route.ts';

const SESSION_SECRET = 'model-lab-route-tests-secret-value';
const SHA = 'b'.repeat(64);
const json = { 'content-type': 'application/json' };

function request(path: string, init: { method?: string; headers?: HeadersInit; body?: BodyInit } = {}, token?: string) {
  const headers = new Headers(init.headers);
  if (token) headers.set('cookie', `${SESSION_COOKIE}=${token}`);
  if (!headers.has('host')) headers.set('host', 'localhost');
  if (!headers.has('origin')) headers.set('origin', 'http://localhost');
  return new NextRequest(`http://localhost${path}`, { ...init, headers });
}

async function withSession(run: (token: string) => Promise<void>) {
  const original = {
    secret: process.env.VISIONAI_SESSION_SECRET,
    lab: process.env.VISIONAI_MODEL_LAB_DB,
    review: process.env.VISIONAI_AI_REVIEW_DB,
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
  };
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  process.env.VISIONAI_MODEL_LAB_DB = ':memory:';
  process.env.VISIONAI_AI_REVIEW_DB = ':memory:';
  delete process.env.VERCEL;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  closeModelLabStoreForTests();
  closeCandidateStoreForTests();
  try {
    await run(await createSessionToken());
  } finally {
    closeModelLabStoreForTests();
    closeCandidateStoreForTests();
    for (const [key, name] of [
      ['secret', 'VISIONAI_SESSION_SECRET'], ['lab', 'VISIONAI_MODEL_LAB_DB'],
      ['review', 'VISIONAI_AI_REVIEW_DB'], ['vercel', 'VERCEL'],
      ['url', 'TURSO_DATABASE_URL'], ['token', 'TURSO_AUTH_TOKEN'],
    ] as const) {
      const value = original[key];
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}

function candidate(overrides: Partial<ModelCandidate> = {}): ModelCandidate {
  return {
    ...registerCandidate({
      candidateId: 'knife-candidate-001-abcd1234',
      modelKey: 'knife',
      productionVersion: 'knife-v1',
      datasetVersion: 'dataset-v0007',
      trainingJobId: 'job-1',
      createdAt: '2026-09-18T12:00:00.000Z',
      artifact: { path: 'artifacts/candidates/knife-v2.onnx', sha256: SHA, bytes: 1_024 },
    }),
    ...overrides,
  };
}

const patch = (id: string, body: unknown, token?: string) => PATCH(
  request(`/api/model-lab/candidates/${id}`, { method: 'PATCH', headers: json, body: JSON.stringify(body) }, token),
  { params: Promise.resolve({ id }) },
);

test('concurrent decisions cannot overwrite a terminal rejection from the same snapshot', async () => {
  await withSession(async (token) => {
    const database = new Database(':memory:');
    let reads = 0;
    let release: () => void = () => undefined;
    const bothRead = new Promise<void>((resolve) => { release = resolve; });
    const run = async ({ sql, args = [] }: { sql: string; args?: unknown[] }) => {
      const query = database.prepare(sql);
      const answer = query.reader
        ? { rows: query.all(...args), rowsAffected: 0 }
        : { rows: [], rowsAffected: query.run(...args).changes };
      if (sql.startsWith('SELECT * FROM ai_model_candidates WHERE')) {
        // Both instances read the same pre-transition row before either writes.
        reads += 1;
        if (reads === 2) release();
        await bothRead;
      }
      return answer;
    };
    setTursoClientFactoryForTests(() => ({
      execute: run,
      batch: async (statements: Array<{ sql: string; args?: unknown[] }>) => Promise.all(statements.map(run)),
      close() {},
    }) as never);
    process.env.TURSO_DATABASE_URL = 'https://example.invalid';
    process.env.TURSO_AUTH_TOKEN = 'test-placeholder';
    try {
      const initial = advanceCandidate(candidate(), 'benchmark_passed', { metrics: { precision: 0.81 } });
      await saveCandidate(initial);
      const responses = await Promise.all([
        patch(initial.candidateId, { action: 'reject' }, token),
        patch(initial.candidateId, { action: 'approve' }, token),
      ]);
      assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
    } finally {
      closeModelLabStoreForTests();
      setTursoClientFactoryForTests();
      database.close();
    }
  });
});

/* -- the usual contract --------------------------------------------------- */

test('model lab routes require authentication', async () => {
  const responses = await Promise.all([
    GET(request('/api/model-lab')),
    patch('knife-candidate-001-abcd1234', { action: 'approve' }),
  ]);
  assert.deepEqual(responses.map((response) => response.status), [401, 401]);
  assert.ok(responses.every((response) => response.headers.get('cache-control')?.includes('no-store')));
});

test('the mutating route rejects a cross-origin caller', async () => {
  const response = await PATCH(request('/api/model-lab/candidates/x', {
    method: 'PATCH',
    headers: { ...json, origin: 'https://attacker.example', host: 'localhost' },
    body: '{"action":"approve"}',
  }), { params: Promise.resolve({ id: 'x' }) });
  assert.equal(response.status, 403);
});

test('an invalid action is refused', async () => {
  await withSession(async (token) => {
    for (const body of [{ action: 'delete_production' }, {}, { action: 42 }]) {
      const response = await patch('x', body, token);
      assert.equal(response.status, 400, `${JSON.stringify(body)} was accepted`);
    }
  });
});

/* -- the ceiling ---------------------------------------------------------- */

test('promotion is refused by name, not lumped in with invalid input', async () => {
  // Promotion is a deliberate manual step outside the web application, and the
  // refusal should be legible to whoever tried it.
  await withSession(async (token) => {
    for (const body of [{ action: 'promote' }, { action: 'approve', status: 'promoted' }]) {
      const response = await patch('knife-candidate-001-abcd1234', body, token);
      assert.equal(response.status, 403);
      const payload = await response.json() as { error: string };
      assert.match(payload.error, /thủ công/);
    }
  });
});

test('a candidate that has not been benchmarked cannot be approved', async () => {
  await withSession(async (token) => {
    await saveCandidate(candidate());
    const response = await patch('knife-candidate-001-abcd1234', { action: 'approve' }, token);
    assert.equal(response.status, 409);
    const payload = await response.json() as { error: string };
    assert.match(payload.error, /chưa qua benchmark/i);
  });
});

test('a candidate whose benchmark failed cannot be approved', async () => {
  await withSession(async (token) => {
    await saveCandidate(advanceCandidate(candidate(), 'benchmark_failed'));
    const response = await patch('knife-candidate-001-abcd1234', { action: 'approve' }, token);
    assert.equal(response.status, 409);
  });
});

test('approval records a decision and moves no bytes', async () => {
  await withSession(async (token) => {
    await saveCandidate(advanceCandidate(candidate(), 'benchmark_passed', { metrics: { precision: 0.81 } }));
    const response = await patch('knife-candidate-001-abcd1234', { action: 'approve' }, token);
    assert.equal(response.status, 200);
    const payload = await response.json() as { candidate: ModelCandidate };
    assert.equal(payload.candidate.status, 'approved');
    assert.ok(payload.candidate.approvedBy);
    // The artifact is exactly where it was, and still outside the production
    // model directory.
    assert.equal(payload.candidate.artifact.path, 'artifacts/candidates/knife-v2.onnx');
    assert.ok(!payload.candidate.artifact.path.startsWith('public/models'));
  });
});

test('an illegal transition is a 409 with the reason, not a silent no-op', async () => {
  await withSession(async (token) => {
    await saveCandidate(candidate());
    // trained → shadow skips the benchmark.
    const response = await patch('knife-candidate-001-abcd1234', { action: 'shadow' }, token);
    assert.equal(response.status, 409);
    const payload = await response.json() as { error: string };
    assert.match(payload.error, /Không thể chuyển/);
  });
});

test('a candidate that does not exist is a 404', async () => {
  await withSession(async (token) => {
    assert.equal((await patch('missing', { action: 'reject' }, token)).status, 404);
  });
});

/* -- reading the lab ------------------------------------------------------ */

test('the lab reports jobs, candidates and why training has not started', async () => {
  await withSession(async (token) => {
    await saveTrainingJob(createTrainingJob({
      id: 'job-1', modelKey: 'knife', modelFamily: 'yolo',
      datasetVersion: 'dataset-v0007', datasetContentHash: SHA,
      hyperparameters: {
        seed: 42, epochs: 50, batchSize: 16, imageSize: 640,
        learningRate: 0.001, optimizer: 'adamw', baseWeights: 'knife-v1',
      },
      createdAt: '2026-09-18T12:00:00.000Z', hardware: 'cpu',
      sourceCommit: 'cddd3dc', environment: {},
    }));
    await saveCandidate(candidate());

    const response = await GET(request('/api/model-lab', {}, token));
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('cache-control')?.includes('no-store'));
    const payload = await response.json() as {
      jobs: unknown[]; candidates: ModelCandidate[];
      trainTrigger: { start: boolean; reason: string };
    };
    assert.equal(payload.jobs.length, 1);
    assert.equal(payload.candidates.length, 1);
    assert.equal(payload.candidates[0].metrics, null, 'an unmeasured candidate says so');
    // An operator should be able to see why nothing is training rather than
    // watching nothing happen.
    assert.equal(payload.trainTrigger.start, false);
    assert.ok(payload.trainTrigger.reason.length > 0);
  });
});

test('an empty lab reads as empty rather than failing', async () => {
  await withSession(async (token) => {
    const response = await GET(request('/api/model-lab', {}, token));
    assert.equal(response.status, 200);
    const payload = await response.json() as { jobs: unknown[]; candidates: unknown[] };
    assert.deepEqual(payload.jobs, []);
    assert.deepEqual(payload.candidates, []);
  });
});
