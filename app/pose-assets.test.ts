import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { POSE_RUNTIME } from './pose-assets.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageDir = path.join(root, 'node_modules', '@mediapipe', 'tasks-vision');

// The worker imports the JavaScript API from the npm package and loads the
// wasm runtime from public/. If an upgrade moves one without the other, the
// API calls into a binary it was not built against. Byte equality is the only
// check that cannot be fooled.
test('the self-hosted MediaPipe runtime is byte-identical to the installed package', () => {
  const installed = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as { version: string };
  assert.equal(installed.version, POSE_RUNTIME.packageVersion);

  for (const [url, name] of [
    [POSE_RUNTIME.loaderUrl, 'vision_wasm_module_internal.js'],
    [POSE_RUNTIME.wasmUrl, 'vision_wasm_module_internal.wasm'],
  ] as const) {
    const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
    assert.equal(
      digest(path.join(root, 'public', url)),
      digest(path.join(packageDir, 'wasm', name)),
      `${url} differs from the package's ${name}`,
    );
  }
});
