import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  describeRegistry,
  resolveModelRegistry,
  validateSessionContract,
} from './model-registry.ts';
import type { ModelManifest } from '../../app/vision.ts';

const entry = (overrides: Record<string, unknown> = {}) => ({
  url: '/models/x/model.onnx',
  externalData: [],
  classes: ['a', 'b'],
  threshold: 0.3,
  inputSize: 640,
  ...overrides,
});

const manifestOf = (models: Record<string, unknown>) => models as unknown as ModelManifest;

test('model chưa xuất bản không được đánh dấu là có thể tải', () => {
  const registry = resolveModelRegistry(manifestOf({
    knife: entry({ published: true, sha256: 'a'.repeat(64) }),
    weapon: entry({ published: false, unavailableReason: 'binary chưa bao giờ tồn tại' }),
  }));
  assert.deepEqual(registry.loadable, ['knife']);
  assert.deepEqual(registry.unavailable, ['weapon']);
  assert.equal(registry.models.weapon.loadable, false);
  assert.match(registry.models.weapon.reason, /chưa bao giờ tồn tại/);
});

test('thiếu hash vẫn tải được nhưng phải báo là chưa kiểm tra toàn vẹn', () => {
  const registry = resolveModelRegistry(manifestOf({ knife: entry({ published: true }) }));
  assert.deepEqual(registry.loadable, ['knife']);
  assert.deepEqual(registry.unverified, ['knife']);
  assert.match(registry.models.knife.reason, /không khai báo SHA-256/);
  assert.equal(registry.models.knife.sha256, null);
});

test('hash sai độ dài bị coi như không có', () => {
  const registry = resolveModelRegistry(manifestOf({ knife: entry({ published: true, sha256: 'abc' }) }));
  assert.equal(registry.models.knife.sha256, null);
  assert.deepEqual(registry.unverified, ['knife']);
});

test('thiếu trường published thì coi như đã xuất bản, giữ hành vi manifest cũ', () => {
  const registry = resolveModelRegistry(manifestOf({ knife: entry() }));
  assert.equal(registry.models.knife.loadable, true);
});

test('hợp đồng output phát hiện số lớp không khớp', () => {
  const [availability] = Object.values(resolveModelRegistry(manifestOf({
    knife: entry({ published: true, classes: ['knife'], inputShape: [1, 3, 512, 512], inputSize: 512 }),
  })).models);
  const session = { inputNames: ['images'], outputNames: ['output0'] };

  assert.deepEqual(
    validateSessionContract(availability, session, { inputShape: [1, 3, 512, 512], outputDims: [1, 5, 8400] }),
    [],
    '1 lớp + 4 giá trị box = 5 kênh là đúng',
  );

  // Three channels cannot carry one class plus a box: the decoder would
  // reinterpret the tensor and emit boxes in the wrong places.
  const violations = validateSessionContract(availability, session, {
    inputShape: [1, 3, 512, 512], outputDims: [1, 3, 8400],
  });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].field, 'outputAttributes');
});

test('hợp đồng input phát hiện kích thước khác', () => {
  const availability = resolveModelRegistry(manifestOf({
    knife: entry({ published: true, inputShape: [1, 3, 512, 512], inputSize: 512 }),
  })).models.knife;
  const violations = validateSessionContract(
    availability,
    { inputNames: ['images'], outputNames: ['output0'] },
    { inputShape: [1, 3, 640, 640], outputDims: [1, 6, 8400] },
  );
  assert.deepEqual(violations.map((item) => item.field), ['inputShape']);
});

test('chiều động (0) khớp với mọi giá trị', () => {
  const availability = resolveModelRegistry(manifestOf({
    knife: entry({ published: true, inputShape: [0, 3, 0, 0], inputSize: 512 }),
  })).models.knife;
  assert.deepEqual(
    validateSessionContract(
      availability,
      { inputNames: ['images'], outputNames: ['output0'] },
      { inputShape: [1, 3, 512, 512], outputDims: [1, 6, 8400] },
    ),
    [],
  );
});

test('output không phải rank 3 bị từ chối', () => {
  const availability = resolveModelRegistry(manifestOf({ knife: entry({ published: true }) })).models.knife;
  const violations = validateSessionContract(
    availability,
    { inputNames: ['images'], outputNames: ['output0'] },
    { outputDims: [1, 8400] },
  );
  assert.deepEqual(violations.map((item) => item.field), ['outputRank']);
});

test('session không có input hoặc output bị từ chối', () => {
  const availability = resolveModelRegistry(manifestOf({ knife: entry({ published: true }) })).models.knife;
  const violations = validateSessionContract(availability, { inputNames: [], outputNames: [] });
  assert.deepEqual(violations.map((item) => item.field), ['inputNames', 'outputNames']);
});

// --- The shipped manifest must agree with the files on disk ------------------
// This is the check that was missing: the manifest declared five models while two
// binaries existed, and the loader tried to fetch one of the three that did not.

test('manifest production khớp với model thực sự có trên đĩa', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../../public/models/manifest.json', import.meta.url), 'utf8'),
  ) as Record<string, { url: string; published?: boolean; sha256?: string }>;
  const registry = resolveModelRegistry(manifest as unknown as ModelManifest);

  // The ONNX files that exist in public/models: COCO (phone + posture), knife and
  // the phone-box verifier (app/phone-verifier.ts).
  assert.deepEqual(registry.unavailable, ['phoneFallback', 'weapon']);
  assert.deepEqual(registry.loadable, ['knife', 'phone', 'phoneVerifier', 'posture']);
  assert.deepEqual(registry.unverified, [], 'mọi model đã xuất bản phải có hash');
  assert.match(describeRegistry(registry), /không có trong bản build: phoneFallback, weapon/);
});

test('mọi hash trong manifest khớp với nội dung tệp', async () => {
  const { createHash } = await import('node:crypto');
  const manifest = JSON.parse(
    readFileSync(new URL('../../public/models/manifest.json', import.meta.url), 'utf8'),
  ) as Record<string, { url: string; published?: boolean; sha256?: string }>;
  // phone and posture are both rewritten onto the shared COCO detector by
  // loadManifest(), so their declared hash must be the COCO file's.
  const files: Record<string, string> = {
    phone: '../../public/models/coco/model.onnx',
    posture: '../../public/models/coco/model.onnx',
    knife: '../../public/models/knife/model.onnx',
  };
  for (const [key, relative] of Object.entries(files)) {
    const bytes = readFileSync(new URL(relative, import.meta.url));
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(manifest[key].sha256, digest, `${key}: hash manifest không khớp tệp`);
  }
});
