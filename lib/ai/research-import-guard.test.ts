import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { researchImporters } from './research-import-guard.ts';

const RESEARCH = ['fall-box-candidate', 'out-of-sight-check'];

test('no app, lib or electron file imports a research-only module', () => {
  assert.deepEqual(researchImporters(new URL('../../', import.meta.url), ['app', 'lib', 'electron'], RESEARCH), []);
});

test('the guard finds a wrong import in a fake app (it really scans)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'visionai-guard-'));
  try {
    mkdirSync(join(dir, 'app', 'deep'), { recursive: true });
    writeFileSync(join(dir, 'app', 'deep', 'page.tsx'), "import { OutOfSightCheck } from '../../lib/ai/out-of-sight-check.ts';\n");
    writeFileSync(join(dir, 'app', 'ok.ts'), "import { x } from './fall-alert.ts';\n");
    writeFileSync(join(dir, 'app', 'lazy.ts'), "const m = await import('../lib/ai/fall-box-candidate.ts');\n");
    const found = researchImporters(pathToFileURL(dir + '/'), ['app'], RESEARCH).map((p) => p.replace(dir, '')).sort();
    assert.deepEqual(found, [join('/app', 'deep', 'page.tsx'), join('/app', 'lazy.ts')].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
