import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';

/**
 * The packaging config, checked against the schema electron-builder itself
 * ships.
 *
 * A release config is the one thing here that cannot be proven by running it:
 * producing an installer needs Windows, NSIS and a downloaded Electron binary.
 * What can be proven is that every key means something to the tool — a
 * misspelled option in electron-builder is not an error, it is silence, and the
 * silence looks exactly like a setting that did not take effect.
 */

/** Found by looking, because this file is run two ways: `pnpm --dir electron`
 * puts the working directory here, `node --test electron/...` from the repo root
 * does not. `import.meta` is not an option — these sources compile to CommonJS,
 * where it is a syntax error. main.ts is what tells the two directories apart. */
function electronDirectory() {
  const cwd = process.cwd();
  for (const candidate of [cwd, join(cwd, 'electron')]) {
    if (existsSync(join(candidate, 'package.json')) && existsSync(join(candidate, 'main.ts'))) {
      return candidate;
    }
  }
  throw new Error('Không tìm thấy thư mục electron/ từ thư mục làm việc hiện tại.');
}

const electronDir = electronDirectory();

const pkg = JSON.parse(readFileSync(join(electronDir, 'package.json'), 'utf8')) as {
  main: string;
  dependencies: Record<string, string>;
  repository: { type: string; url: string };
  scripts: Record<string, string>;
  build: Record<string, unknown>;
};

/** Resolved through electron-builder rather than directly: under pnpm's strict
 * layout app-builder-lib is electron-builder's dependency, not ours, so it is
 * not reachable from here by name. */
const schemaPath = createRequire(
  createRequire(join(electronDir, 'package.json')).resolve('electron-builder'),
).resolve('app-builder-lib/scheme.json');

const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
  properties: Record<string, unknown>;
  definitions: Record<string, { properties?: Record<string, unknown> }>;
};

/** The top-level build options sit on the schema root; everything else is a
 * named definition. */
function propertiesOf(definition: string | null) {
  const properties = definition === null ? schema.properties : schema.definitions[definition]?.properties;
  assert.ok(properties, `schema không có định nghĩa ${definition}`);
  return properties;
}

/** electron-builder ignores a key it does not know. Every option set here is
 * therefore asserted to exist, or it is a setting that quietly does nothing. */
function assertKnownKeys(value: unknown, definition: string | null, path: string) {
  const properties = propertiesOf(definition);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    assert.ok(key in properties, `${path}.${key} không phải tuỳ chọn electron-builder biết`);
  }
}

test('mọi tuỳ chọn đóng gói đều là tuỳ chọn electron-builder hiểu', () => {
  assertKnownKeys(pkg.build, null, 'build');
  assertKnownKeys(pkg.build.win, 'WindowsConfiguration', 'build.win');
  assertKnownKeys(pkg.build.nsis, 'NsisOptions', 'build.nsis');
  assertKnownKeys(
    (pkg.build.win as { signtoolOptions: unknown }).signtoolOptions,
    'WindowsSigntoolConfiguration',
    'build.win.signtoolOptions',
  );
});

test('không khai báo nền tảng mà ứng dụng không giữ được mật khẩu camera', () => {
  // electron/store.ts từ chối lưu camera khi OS không cung cấp kho mã hoá, và
  // câu lỗi nó in ra nói thẳng là Windows. Khai báo target mac/linux là quảng
  // cáo một bản cài không cất nổi mật khẩu.
  assert.equal('mac' in pkg.build, false);
  assert.equal('linux' in pkg.build, false);
  assert.ok(pkg.build.win, 'Windows là nền tảng duy nhất được phát hành');
});

test('không có chứng chỉ nào nằm trong repo', () => {
  // electron-builder đọc CSC_LINK/CSC_KEY_PASSWORD từ môi trường. Một chứng chỉ
  // nằm trong repo là chứng chỉ mà bất kỳ ai clone về cũng ký được.
  const signtool = (pkg.build.win as { signtoolOptions: Record<string, unknown> }).signtoolOptions;
  for (const key of ['certificateFile', 'certificatePassword', 'certificateSubjectName', 'certificateSha1']) {
    assert.equal(key in signtool, false, `${key} không được cấu hình sẵn trong repo`);
  }
  const serialised = JSON.stringify(pkg.build);
  assert.doesNotMatch(serialised, /\.pfx|\.p12|BEGIN [A-Z ]*PRIVATE KEY/i);
});

test('bản cập nhật phải kiểm tra chữ ký, không được tắt', () => {
  // electron-updater xác minh chữ ký của thứ nó tải về trước khi chạy. Tắt nó đi
  // là biến trình cập nhật thành một đường chạy mã tuỳ ý từ xa.
  assert.equal('verifyUpdateCodeSignature' in (pkg.build.win as object), false,
    'để nguyên mặc định; tắt xác minh chữ ký là một cửa hậu');
});

test('có khai báo nơi phát hành, nếu không thì trình cập nhật không biết hỏi ai', () => {
  const publish = pkg.build.publish as Array<{ provider: string; owner: string; repo: string }>;
  assert.ok(Array.isArray(publish) && publish.length > 0);
  assert.equal(publish[0].provider, 'github');
  assert.equal(publish[0].owner, 'bao0969');
  assert.equal(publish[0].repo, 'visionai-releases');
  assert.ok(pkg.dependencies['electron-updater'], 'khai báo nơi phát hành mà không có client thì vô nghĩa');
  assert.deepEqual(pkg.repository, {
    type: 'git',
    url: 'https://github.com/bao0969/visionai-releases.git',
  });
});

test('lệnh dựng mặc định không tự ý phát hành', () => {
  // `pack` là để thử tại chỗ. Một lệnh dựng tự đẩy lên release là cách một bản
  // thử nghiệm trở thành bản phát hành mà không ai quyết định điều đó.
  assert.match(pkg.scripts.pack, /--publish never/);
  assert.match(pkg.scripts.release, /--publish always/);
});

test('UI smoke dùng loopback fixture và không phụ thuộc dev server đang chạy', () => {
  assert.equal(pkg.scripts.smoke, 'pnpm run compile && node smoke.cjs');
  const harness = readFileSync(join(electronDir, 'smoke.cjs'), 'utf8');
  assert.match(harness, /listen\(0, '127\.0\.0\.1'/);
  assert.match(harness, /VISIONAI_SMOKE_USER_DATA/);
});

test('mọi thứ main.js cần lúc chạy đều được đóng gói', () => {
  const files = pkg.build.files as string[];
  assert.ok(files.some((pattern) => pattern.startsWith('dist/')), 'thiếu mã đã biên dịch');
  assert.ok(files.includes('package.json'), 'electron đọc package.json để biết entry point');
  assert.match(pkg.main, /^dist\//);
  // ffmpeg-static là một binary; nằm trong asar thì không chạy được.
  assert.deepEqual(pkg.build.asarUnpack, ['node_modules/ffmpeg-static/**']);
});
