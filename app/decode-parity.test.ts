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
