import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { applyReview } from './candidate.ts';
import { closeCandidateStoreForTests, getCandidate, insertCandidate, saveCandidateReview } from './candidate-store.ts';

test('dataset CLI publishes every review, preserves holdouts, prefers current labels and refuses corrupt history', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-dataset-cli-'));
  const names = ['VISIONAI_AI_REVIEW_DB', 'VERCEL', 'TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN'];
  const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  process.env.VISIONAI_AI_REVIEW_DB = path.join(directory, 'reviews.db');
  closeCandidateStoreForTests();
  const output = path.join(directory, 'versions');
  const run = (args: string[] = []) => spawnSync(process.execPath, [
    '--experimental-strip-types', fileURLToPath(new URL('../../scripts/build-dataset.ts', import.meta.url)),
    '--out', output, ...args,
  ], { encoding: 'utf8', env: process.env, timeout: 30_000 });
  const readRecords = (version: string): Array<Record<string, unknown>> => fs.readFileSync(path.join(output, version, 'records.jsonl'), 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line));
  try {
    for (let index = 0; index < 250; index += 1) {
      const sample = await insertCandidate({
        id: `fixture-${index}`, createdAt: '2026-09-18T08:00:00.000Z',
        source: { cameraId: `fixture-camera-${index}`, sourceType: 'rtsp', capturedAt: '2026-09-18T07:59:59.000Z' },
        prediction: { model: 'knife', modelVersion: 'fixture-version', label: 'knife', confidence: 0.54, threshold: 0.45 },
        hardExampleReasons: ['near_threshold'], priority: 3, evidence: {},
        environment: { frameWidth: 1280, frameHeight: 720 }, privacy: { audioIncluded: false, anonymized: false },
      });
      assert.ok(sample);
      await saveCandidateReview(applyReview(sample, { status: 'accepted', reviewedAt: '2026-09-18T08:05:00.000Z' }));
    }
    const first = run();
    assert.equal(first.status, 0, first.stderr || first.error?.message);
    const before = readRecords('dataset-v0001');
    assert.equal(before.length, 250);
    const manifest = JSON.parse(fs.readFileSync(path.join(output, 'dataset-v0001', 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.reviewedExport, { loaded: 250, available: 250, complete: true });
    const changed = await getCandidate('fixture-0');
    assert.ok(changed);
    await saveCandidateReview(applyReview(changed, { status: 'rejected', reasons: ['false_positive'], reviewedAt: '2026-09-18T08:06:00.000Z' }));
    const second = run(['--base', path.join(output, 'dataset-v0001', 'records.jsonl')]);
    assert.equal(second.status, 0, second.stderr || second.error?.message);
    const after = readRecords('dataset-v0002');
    assert.equal(after.length, 250);
    assert.equal(after.find((row) => row.sample_id === 'fixture-0')?.polarity, 'negative');
    const splits = new Map(before.map((row) => [row.sample_id, row.split]));
    assert.ok(after.every((row) => splits.get(row.sample_id) === row.split));
    // A published version is also checked when no --base was requested.
    const third = run();
    assert.equal(third.status, 0, third.stderr || third.error?.message);
    assert.ok(readRecords('dataset-v0003').every((row) => splits.get(row.sample_id) === row.split));
    fs.appendFileSync(path.join(output, 'dataset-v0001', 'records.jsonl'), JSON.stringify(before[0]) + '\n');
    const corrupt = run();
    assert.equal(corrupt.status, 1);
    assert.match(corrupt.stderr, /corrupt|contentHash|sampleCount/);
    assert.equal(fs.existsSync(path.join(output, 'dataset-v0004')), false);
  } finally {
    closeCandidateStoreForTests();
    for (const name of names) {
      if (original[name] === undefined) delete process.env[name]; else process.env[name] = original[name];
    }
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
