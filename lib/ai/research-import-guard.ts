/** Test helper: files under `roots` (relative to `base`) that import one of the
 * research-only modules. Uses fileURLToPath so Windows paths (E:\\...) work. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function researchImporters(base: URL, roots: readonly string[], modules: readonly string[]): string[] {
  const root = fileURLToPath(base);
  const offenders: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) { walk(path); continue; }
      if (!/\.(ts|tsx|mts|js|mjs)$/.test(name)) continue;
      if (modules.some((m) => name.startsWith(m)) || name === 'research-import-guard.ts' || name.startsWith('research-import-guard.')) continue;
      const text = readFileSync(path, 'utf8');
      if (modules.some((m) => new RegExp(`(from|import)\\s*\\(?\\s*['"][^'"]*${m}(\\.ts)?['"]`).test(text))) offenders.push(path);
    }
  };
  for (const r of roots) walk(join(root, r));
  return offenders;
}
