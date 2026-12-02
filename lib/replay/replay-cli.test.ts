import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = fileURLToPath(new URL('../../scripts/replay-benchmark.ts', import.meta.url));

function fixture(timed: boolean, dark = false) {
  return Array.from({ length: 20 }, (_, i) => ({
    sample_id: `fixture-${i}`, video_id: 'fixture-video', camera_id: 'fixture-camera', timestamp_ms: i*200,
    frame_width: 960, frame_height: 540,
    people: [{ bbox: [100, 100, 300, 500], score: 0.9, posture: 'standing' }], phones: [],
    knives: [{ bbox: [180, 180, 220, 260], score: 0.8 }],
    ...(timed ? { knife_scan: { frame_id: Math.floor(i/4), capture_time_ms: Math.floor(i/4)*800, generation: 0 } } : {}),
    ...(dark ? { quality: { compromised: true, reason: 'too-dark' } } : {}),
  }));
}

function run(lines: readonly object[], args: string[] = []) {
  const folder = mkdtempSync(join(tmpdir(), 'visionai-scan-replay-'));
  try {
    const detections = join(folder, 'detections.jsonl');
    const truth = join(folder, 'truth.json');
    const output = join(folder, 'report.json');
    writeFileSync(detections, lines.map((line) => JSON.stringify(line)).join('\n'));
    writeFileSync(truth, JSON.stringify({ annotatedBehaviors: ['knife_holder'], events: [
      { videoId: 'fixture-video', behavior: 'knife_holder', startMs: 0, endMs: 3_800 },
    ] }));
    const result = spawnSync(process.execPath, ['--experimental-strip-types', script,
      '--detections', detections, '--truth', truth, '--out', output, ...args],
    { cwd: root, encoding: 'utf8', timeout: 15_000 });
    assert.ifError(result.error);
    return { status: result.status, report: JSON.parse(readFileSync(output, 'utf8')) };
  } finally {
    assert.equal(dirname(resolve(folder)), resolve(tmpdir()));
    assert.ok(basename(folder).startsWith('visionai-scan-replay-'));
    rmSync(folder, { recursive: true, force: true });
  }
}

test('CLI raw frame boxes cannot certify a measured knife alert benchmark', () => {
  const { status, report } = run(fixture(false));
  assert.equal(status, 1);
  assert.equal(report.status, 'DATA_GAP');
  assert.equal(report.promotable, false);
  assert.equal(report.knifeScanTimingMeasured, false);
  assert.ok(report.blockers.some((reason: string) => reason.includes('worker scan timing')));
});

test('CLI preserves scan identity/timing and a fixed knife score threshold', () => {
  const { status, report } = run(fixture(true), ['--knife-threshold', '0.2']);
  assert.equal(status, 0);
  assert.equal(report.knifeScanTimingMeasured, true);
  assert.equal(report.evidenceReady, true);
  assert.equal(report.promotable, false);
  assert.equal(report.promotionStatus, 'NOT_EVALUATED');
  const knifeEvents = report.events.filter((event: { behavior: string }) => event.behavior === 'knife_holder');
  assert.equal(knifeEvents.length, 1);
  assert.equal(knifeEvents[0].captureTime, 2_000);
  const filtered = run(fixture(true), ['--knife-threshold', '0.9']);
  assert.equal(filtered.report.knifeThreshold, 0.9);
  assert.equal(filtered.report.metrics.behaviors.knife_holder.recall, 0);
  assert.equal(filtered.report.promotable, false);
  assert.deepEqual(filtered.report.events.filter((event: { behavior: string }) => event.behavior === 'knife_holder'), []);
});

test('CLI reports a data gap when the worker log recorded no usable knife scans', () => {
  const withoutScan = fixture(true).map((line) => ({ ...line, knife_scan: null, knives: [] }));
  const staleScans = fixture(true).map((line) => ({
    ...line, knife_scan: { frame_id: 1, capture_time_ms: line.timestamp_ms - 2_000, generation: 0 },
  }));

  for (const lines of [withoutScan, staleScans]) {
    const { status, report } = run(lines);
    assert.equal(status, 1);
    assert.equal(report.status, 'DATA_GAP');
    assert.equal(report.knifeScanTimingMeasured, false);
    assert.equal(report.metrics.behaviors.knife_holder.counts.fn, 1);
    assert.ok(report.blockers.some((reason: string) => reason.includes('no usable knife worker scans')));
  }
});

test('CLI keeps clips without a worker result in coverage when other clips have measured scans', () => {
  const withoutScan = fixture(true).map((line) => ({ ...line, knife_scan: null, knives: [] }));
  const measured = fixture(true).map((line) => ({
    ...line, sample_id: `measured-${line.sample_id}`, video_id: 'measured-video', knives: [],
  }));
  const { status, report } = run([...withoutScan, ...measured]);
  assert.equal(status, 0);
  assert.equal(report.knifeScanTimingMeasured, true);
  assert.equal(report.metrics.coverage.clips, 2);
  assert.equal(report.metrics.coverage.durationMs, 7_600);
  assert.equal(report.metrics.behaviors.knife_holder.counts.fn, 1);
});

test('CLI does not discard recorded bad-frame quality and turn noise into a knife alert', () => {
  const { report } = run(fixture(true, true));
  assert.deepEqual(report.events.filter((event: { behavior: string }) => event.behavior === 'knife_holder'), []);
  assert.equal(report.metrics.behaviors.knife_holder.counts.fn, 1);
  assert.equal(report.promotable, false);
});
