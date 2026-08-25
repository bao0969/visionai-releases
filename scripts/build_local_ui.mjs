/** Build the Flask dashboard's CSS and vendor JS without runtime CDNs. */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(scriptDirectory, '..');
const projectRoot = path.resolve(webRoot, '..');
const staticRoot = path.join(projectRoot, 'static');
const vendorRoot = path.join(staticRoot, 'vendor');
const cssTarget = path.join(staticRoot, 'tailwind.min.css');
const chartSource = path.join(webRoot, 'node_modules', 'chart.js', 'dist', 'chart.umd.min.js');
const chartTarget = path.join(vendorRoot, 'chart.umd.min.js');

await mkdir(vendorRoot, { recursive: true });
const input = [
  '@import "tailwindcss" source(none);',
  `@source "${path.join(projectRoot, 'templates').replaceAll('\\', '/')}";`,
].join('\n');
const result = await postcss([
  tailwindcss({ base: projectRoot, optimize: true }),
]).process(input, { from: path.join(webRoot, 'local-tailwind.source.css') });
await writeFile(cssTarget, result.css, 'utf8');
await copyFile(chartSource, chartTarget);

async function inventory(filePath) {
  const content = await readFile(filePath);
  return {
    file: path.relative(projectRoot, filePath).replaceAll('\\', '/'),
    bytes: content.byteLength,
    sha256: createHash('sha256').update(content).digest('hex'),
  };
}

const manifest = {
  generatedAt: new Date().toISOString(),
  assets: [await inventory(cssTarget), await inventory(chartTarget)],
};
await writeFile(
  path.join(vendorRoot, 'manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8',
);
console.log(JSON.stringify(manifest));
