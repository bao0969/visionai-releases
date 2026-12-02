import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, realpath, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import builder from 'electron-builder';

const scripts = fileURLToPath(new URL('.', import.meta.url));
const electron = resolve(scripts, '..');
const root = resolve(electron, '..');
const next = join(root, '.next');
const standalone = join(next, 'standalone');
const desktopFlags = {
  NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL: '1',
  NEXT_PUBLIC_VISIONAI_ACTIVE_LEARNING: 'true',
  NEXT_PUBLIC_VISIONAI_MODEL_LAB: 'true',
  NEXT_PUBLIC_VISIONAI_VIDEO_SEARCH: 'true',
  NEXT_PUBLIC_VISIONAI_VOICE_AI: 'true',
  NEXT_PUBLIC_VISIONAI_WIFI_SENSING: 'true',
};

if (process.platform !== 'win32' || process.arch !== 'x64' || process.versions.node.split('.')[0] !== '24') {
  throw new Error('Bộ cài này cần Windows x64 và Node.js 24 để đóng gói.');
}

const signedRelease = process.argv.includes('--signed-release');
const publisher = process.env.VISIONAI_WINDOWS_PUBLISHER?.trim();
const releaseRepo = process.env.GITHUB_REPOSITORY ?? '';
const [releaseOwner, releaseName] = releaseRepo.split('/');
if (signedRelease && (!process.env.CSC_LINK || !publisher || !/^[\w.-]+\/[\w.-]+$/.test(releaseRepo))) {
  throw new Error('Bản phát hành cần chứng thư ký, tên nhà phát hành và repo GitHub hợp lệ.');
}

if (!process.argv.includes('--use-built-web')) {
  const webBuildEnv = { ...process.env, ...desktopFlags };
  delete webBuildEnv.CSC_LINK;
  delete webBuildEnv.CSC_KEY_PASSWORD;
  const build = spawnSync(process.execPath, ['node_modules/next/dist/bin/next', 'build'], {
    cwd: root, env: webBuildEnv, stdio: 'inherit',
  });
  if (build.status !== 0) process.exit(build.status ?? 1);
}
const bundle = await mkdtemp(join(next, 'desktop-bundle-'));

// Next's pnpm trace uses links. NSIS must ship ordinary folders that can be
// extracted without symlink privileges and that share a single React instance.
async function packages(path) {
  const result = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.name.startsWith('@')) {
      result.push({ name: entry.name, path: join(path, entry.name), linked: entry.isSymbolicLink() });
      continue;
    }
    const scope = join(path, entry.name);
    for (const child of await readdir(scope, { withFileTypes: true })) {
      result.push({ name: `${entry.name}/${child.name}`, path: join(scope, child.name), linked: child.isSymbolicLink() });
    }
  }
  return result;
}

const copy = (source, destination, options = {}) =>
  cp(source, destination, { recursive: true, dereference: true, ...options });
const sourceModules = join(standalone, 'node_modules');
const targetModules = join(bundle, 'node_modules');
const virtualStore = join(sourceModules, '.pnpm');
const names = new Map();
const owners = [];
for (const entry of await readdir(virtualStore)) {
  if (entry === 'node_modules') continue;
  const dependencies = join(virtualStore, entry, 'node_modules');
  for (const pkg of await packages(dependencies)) {
    if (pkg.linked) continue;
    const instances = names.get(pkg.name) ?? [];
    instances.push(pkg.path);
    names.set(pkg.name, instances);
    owners.push({ name: pkg.name, path: pkg.path, dependencies });
  }
}
for (const [name, sources] of names) {
  const direct = join(sourceModules, name);
  if (sources.length === 1 || existsSync(direct)) {
    await copy(sources.length === 1 ? sources[0] : direct, join(targetModules, name));
  }
  if (sources.length <= 1) continue;
  for (const owner of owners) {
    const dependency = join(owner.dependencies, name);
    if (!existsSync(dependency) || await realpath(dependency) === await realpath(owner.path)) continue;
    await copy(dependency, join(targetModules, owner.name, 'node_modules', name));
  }
}

await mkdir(join(bundle, '.next'), { recursive: true });
await copy(join(standalone, '.next'), join(bundle, '.next'));
await Promise.all([
  copy(join(standalone, 'server.js'), join(bundle, 'server.js')),
  copy(join(standalone, 'package.json'), join(bundle, 'package.json')),
  copy(join(next, 'static'), join(bundle, '.next', 'static')),
  copy(join(root, 'public'), join(bundle, 'public')),
  copy(process.execPath, join(bundle, 'node.exe')),
  copy(join(scripts, 'desktop-host.cjs'), join(bundle, 'desktop-host.cjs')),
  copy(join(scripts, 'desktop.env.example'), join(bundle, 'desktop.env.example')),
]);
const license = await fetch(`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`, {
  signal: AbortSignal.timeout(20_000),
});
if (!license.ok) throw new Error('Không tải được giấy phép của Node.js đi kèm bộ cài.');
await writeFile(join(bundle, 'LICENSE-Node.txt'), await license.text(), 'utf8');
if (signedRelease) {
  await writeFile(join(bundle, 'release-updates.enabled'), '', 'utf8');
}

const installers = await builder.build({
  projectDir: electron,
  targets: builder.Platform.WINDOWS.createTarget(['nsis'], builder.Arch.x64),
  publish: 'never',
  config: {
    directories: { output: 'release/local' },
    extraResources: [
      { from: bundle, to: 'visionai-local' },
      // electron-builder skips a node_modules folder at the root of a FileSet.
      { from: targetModules, to: 'visionai-local/node_modules' },
    ],
    afterPack: ({ appOutDir }) => {
      const runtime = join(appOutDir, 'resources', 'visionai-local');
      if (!existsSync(join(runtime, 'node_modules', 'next', 'package.json'))) {
        throw new Error('Bộ cài thiếu thư viện chạy giao diện cục bộ.');
      }
    },
    ...(signedRelease && {
      publish: [{ provider: 'github', owner: releaseOwner, repo: releaseName, releaseType: 'release' }],
    }),
    win: {
      icon: join(root, 'public', 'icon-512.png'),
      ...(signedRelease && { forceCodeSigning: true, signtoolOptions: { publisherName: publisher } }),
    },
    nsis: { artifactName: 'VisionAI-Desktop-Setup-${version}.${ext}', differentialPackage: signedRelease, useZip: !signedRelease },
  },
});
console.log(installers.join('\n'));
