import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  decodeDetections,
  deduplicatePeople,
  inferCoarsePosture,
  type Detection,
  type ManifestEntry,
  type RawInference,
} from './vision.ts';
import { letterboxGeometry } from './vision-base.ts';

/** The same fixture tests/test_decode_parity.py checks the Python offline adapter
 * against. Asserting it here too means a change on this side cannot silently
 * break the adapter: whichever side moves first, one of the two suites fails. */
const fixture = JSON.parse(
  readFileSync(new URL('../tests/fixtures/coco-decode-parity.json', import.meta.url), 'utf8'),
) as {
  sourceWidth: number;
  sourceHeight: number;
  inputSize: number;
  classCount: number;
  letterbox: { scale: number; padX: number; padY: number; drawWidth: number; drawHeight: number };
  dims: number[];
  data: number[];
  cases: Array<{ name: string; allowedClassIds: number[]; threshold: number; expected: Array<Record<string, number>> }>;
  posture: { standingRatio: number; expected: Array<Record<string, number | string>> };
};

const classes = Array.from({ length: fixture.classCount }, (_item, index) => `class-${index}`);
const spec = (threshold: number): ManifestEntry =>
  ({ url: '', externalData: [], classes, threshold, inputSize: fixture.inputSize });

const raw: RawInference = {
  data: new Float32Array(fixture.data),
  dims: fixture.dims,
  scale: fixture.letterbox.scale,
  padX: fixture.letterbox.padX,
  padY: fixture.letterbox.padY,
  sourceWidth: fixture.sourceWidth,
  sourceHeight: fixture.sourceHeight,
};

test('decodeDetections khớp fixture dùng chung với adapter Python', () => {
  for (const testCase of fixture.cases) {
    const produced = decodeDetections(
      raw, spec(testCase.threshold), 'phone', new Set(testCase.allowedClassIds),
    );
    assert.equal(produced.length, testCase.expected.length, `${testCase.name}: số lượng box`);
    produced.forEach((item, index) => {
      const want = testCase.expected[index];
      assert.equal(item.classId, want.classId, `${testCase.name}[${index}] classId`);
      for (const key of ['x1', 'y1', 'x2', 'y2', 'score'] as const) {
        assert.ok(
          Math.abs((item[key] as number) - (want[key] as number)) < 1e-6,
          `${testCase.name}[${index}] ${key}: ${item[key]} !== ${want[key]}`,
        );
      }
    });
  }
});

test('tư thế thô khớp fixture, kể cả trạng thái unknown', () => {
  const people: Detection[] = fixture.posture.expected.map((item) => ({
    x1: item.x1 as number, y1: item.y1 as number, x2: item.x2 as number, y2: item.y2 as number,
    score: item.score as number, classId: 0, label: 'person', group: 'posture',
  }));
  const produced = deduplicatePeople(
    inferCoarsePosture(people, fixture.posture.standingRatio, {
      width: fixture.sourceWidth, height: fixture.sourceHeight,
    }),
  );
  assert.deepEqual(
    produced.map((item) => item.posture),
    fixture.posture.expected.map((item) => item.posture),
  );
});

test('hình học letterbox trong fixture đúng với công thức production', () => {
  const scale = Math.min(fixture.inputSize / fixture.sourceWidth, fixture.inputSize / fixture.sourceHeight);
  const drawWidth = Math.round(fixture.sourceWidth * scale);
  const drawHeight = Math.round(fixture.sourceHeight * scale);
  assert.ok(Math.abs(scale - fixture.letterbox.scale) < 1e-9);
  assert.equal(Math.floor((fixture.inputSize - drawWidth) / 2), fixture.letterbox.padX);
  assert.equal(Math.floor((fixture.inputSize - drawHeight) / 2), fixture.letterbox.padY);
});

// --- The knife worker's round trip -------------------------------------
// The worker letterboxes on an OffscreenCanvas in another realm and sends back
// the raw tensor plus the geometry it used; the page decodes that with the same
// decodeDetections() the WebGPU models go through. The two halves have to agree
// about where the frame sat inside the square input, or the boxes land in the
// wrong place and nothing downstream can tell.

const KNIFE_SPEC: ManifestEntry = {
  url: '/models/knife/model.onnx',
  externalData: [],
  classes: ['Dao'],
  threshold: 0.45,
  inputSize: 512,
  published: true,
} as unknown as ManifestEntry;

test('hình học worker dao khớp công thức production', () => {
  // A 16:9 frame into a 512 square: padding goes top and bottom only.
  const geometry = letterboxGeometry(512, 1280, 720);
  assert.ok(Math.abs(geometry.scale - 512 / 1280) < 1e-12);
  assert.equal(geometry.drawWidth, 512);
  assert.equal(geometry.drawHeight, 288);
  assert.equal(geometry.padX, 0);
  assert.equal(geometry.padY, 112);
});

test('box của worker dao giải mã về đúng toạ độ khung hình', () => {
  const sourceWidth = 1280;
  const sourceHeight = 720;
  const { scale, padX, padY } = letterboxGeometry(512, sourceWidth, sourceHeight);

  // A knife at a known place in the frame, projected into model space the way
  // the worker's drawImage() would put it.
  const expected = { x1: 400, y1: 300, x2: 560, y2: 380 };
  const centerX = ((expected.x1 + expected.x2) / 2) * scale + padX;
  const centerY = ((expected.y1 + expected.y2) / 2) * scale + padY;
  const width = (expected.x2 - expected.x1) * scale;
  const height = (expected.y2 - expected.y1) * scale;

  // knife-v1's real output shape: [1, 5, 5376], channel-first, 1 class.
  const points = 5376;
  const data = new Float32Array(5 * points);
  const put = (attribute: number, point: number, value: number) => {
    data[attribute * points + point] = value;
  };
  put(0, 0, centerX); put(1, 0, centerY); put(2, 0, width); put(3, 0, height);
  put(4, 0, 0.91);

  const raw: RawInference = {
    data, dims: [1, 5, points], scale, padX, padY, sourceWidth, sourceHeight,
  };
  const [detection, ...rest] = decodeDetections(raw, KNIFE_SPEC, 'knife');
  assert.equal(rest.length, 0, 'chỉ một box vượt ngưỡng');
  assert.equal(detection.group, 'knife');
  assert.equal(detection.label, 'Dao');
  assert.ok(Math.abs(detection.score - 0.91) < 1e-6);
  for (const edge of ['x1', 'y1', 'x2', 'y2'] as const) {
    assert.ok(
      Math.abs(detection[edge] - expected[edge]) < 0.5,
      `${edge}: ${detection[edge]} != ${expected[edge]}`,
    );
  }
});

test('điểm dưới ngưỡng manifest không trở thành phát hiện dao', () => {
  const points = 5376;
  const data = new Float32Array(5 * points);
  data[0 * points + 0] = 256; data[1 * points + 0] = 256;
  data[2 * points + 0] = 40; data[3 * points + 0] = 20;
  // Just under the manifest's 0.45.
  data[4 * points + 0] = 0.44;
  const { scale, padX, padY } = letterboxGeometry(512, 1280, 720);
  const raw: RawInference = {
    data, dims: [1, 5, points], scale, padX, padY, sourceWidth: 1280, sourceHeight: 720,
  };
  assert.deepEqual(decodeDetections(raw, KNIFE_SPEC, 'knife'), []);
});
