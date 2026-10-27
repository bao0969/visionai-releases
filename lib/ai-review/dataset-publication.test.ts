import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { publishDatasetVersion } from './dataset-publication.ts';
import { createDatasetVersion } from './dataset-version.ts';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-dataset-publication-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const version = createDatasetVersion([], { datasetVersion: 'dataset-v0001',
    createdAt: '2026-10-27T00:00:00.000Z', sourceBranch: 'main', sourceCommit: 'fixture',
    selectionPolicyVersion: 'v2', mixStrategy: { mode: 'natural' }, duplicatesSuppressed: 0 });
  return { root, version };
}

test('a reserved or published version is never overwritten by a second writer', (t) => {
  const { root, version } = fixture(t);
  const target = publishDatasetVersion(root, version);
  const before = fs.readFileSync(path.join(target, 'manifest.json'));
  assert.throws(() => publishDatasetVersion(root, version), { code: 'EEXIST' });
  assert.deepEqual(fs.readFileSync(path.join(target, 'manifest.json')), before);
  assert.ok(fs.existsSync(path.join(target, 'records.jsonl')));
});

test('a publication interrupted after writing records never exposes a complete manifest', (t) => {
  const { root, version } = fixture(t);
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('simulated disk failure'); });
  assert.throws(() => publishDatasetVersion(root, version), /simulated disk failure/);
  rename.mock.restore();
  const target = path.join(root, version.manifest.datasetVersion);
  assert.equal(fs.existsSync(path.join(target, 'manifest.json')), false);
  assert.equal(fs.existsSync(path.join(target, 'records.jsonl')), true);
  assert.throws(() => publishDatasetVersion(root, version), { code: 'EEXIST' });
});
