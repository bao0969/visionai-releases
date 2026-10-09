import { readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const TEST_ROOTS = ['app', 'lib', 'electron'];

// This test validates electron-builder's schema and intentionally belongs to
// the Electron gate, whose install has the desktop-only dependencies it needs.
const ELECTRON_ONLY_TESTS = new Set(['electron/build-config.test.ts']);

// Installed packages and build output are not this repository's tests; electron/
// carries its own node_modules, dist and release once the desktop app is set up.
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'release']);

async function discover(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) files.push(...await discover(path));
    }
    else if (entry.isFile() && entry.name.endsWith('.test.ts')) files.push(path);
  }
  return files;
}

const tests = (await Promise.all(TEST_ROOTS.map(discover)))
  .flat()
  .map((path) => relative(process.cwd(), path).split(sep).join('/'))
  .filter((path) => !ELECTRON_ONLY_TESTS.has(path))
  .sort();

if (tests.length === 0) {
  console.error('No web test files were discovered.');
  process.exit(1);
}

console.log(`Discovered ${tests.length} web test files.`);
const result = spawnSync(
  process.execPath,
  ['--experimental-strip-types', '--test', ...tests],
  { stdio: 'inherit' },
);

if (result.error) throw result.error;
process.exit(result.status ?? 1);
