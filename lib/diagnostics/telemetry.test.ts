import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabaseAdapter, type DatabaseAdapter } from '../db/adapter.ts';
import {
  parseRuntimeTelemetry,
  migrateRuntimeTelemetry,
  readRuntimeTelemetry,
  storeRuntimeTelemetry,
  TELEMETRY_RETENTION_LIMIT,
} from './telemetry.ts';

const NOW = Date.parse('2026-09-21T10:00:00.000Z');

test('concurrent telemetry initialization shares schema work and retries after an outage', async () => {
  const native = createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
  let schemaAttempts = 0;
  let fail = true;
  const database: DatabaseAdapter = { ...native, async batch(statements) {
    if (statements.some((statement) => statement.sql.includes('CREATE TABLE'))) {
      schemaAttempts++;
      if (fail) throw new Error('temporary schema outage');
    }
    return native.batch(statements);
  } };
  try {
    const failed = await Promise.allSettled([migrateRuntimeTelemetry(database), readRuntimeTelemetry(database)]);
    assert.ok(failed.every((outcome) => outcome.status === 'rejected'));
    assert.equal(schemaAttempts, 1, 'concurrent readers share the same initialization');
    fail = false;
    const samples = ['fixture_client_a', 'fixture_client_b'].map((id) => parseRuntimeTelemetry(payload(id), NOW));
    await Promise.all(samples.map(async (sample) => {
      assert.ok(sample.ok);
      assert.equal(await storeRuntimeTelemetry(database, sample.value, NOW), 'stored');
    }));
    assert.equal((await readRuntimeTelemetry(database)).length, 2);
    assert.equal(schemaAttempts, 2, 'a failed attempt retries once; normal reads and writes do no DDL');
    const other = createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
    try { assert.deepEqual(await readRuntimeTelemetry(other), []); }
    finally { other.close(); }
  } finally { native.close(); }
});

function payload(clientId = 'client_12345678', observedAt = NOW) {
  return {
    version: 1,
    clientId,
    source: 'electron',
    observedAt,
    metrics: {
      cameraSource: 'rtsp',
      cameraState: 'connected',
      lastFrameAt: observedAt - 25,
      fps: 9.8,
      inferenceFps: 8.9,
      inferenceLatency: { p50: 42, p95: 88, samples: 120 },
      detectorBackend: 'webgpu',
      modelLoadStatus: 'ready',
      modelLoadDurationMs: 1_240,
      droppedFrames: 3,
      reconnectCount: 1,
      rtspFailures: 1,
      ffmpegFailures: 1,
      alertPipelineLatency: null,
      telegramDeliveryFailures: 0,
      appVersion: '0.2.0',
    },
  };
}

test('telemetry accepts only the bounded metrics contract', () => {
  const result = parseRuntimeTelemetry(payload(), NOW);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.cameraSource, 'rtsp');
  assert.deepEqual(result.value.inferenceLatency, { p50: 42, p95: 88, samples: 120 });
});

test('telemetry rejects free-form fields that could carry URLs or credentials', () => {
  const withUrl = { ...payload(), rtspUrl: 'rtsp://example.invalid/live' };
  const withError = {
    ...payload(),
    metrics: { ...payload().metrics, error: 'token-like diagnostic text' },
  };
  assert.equal(parseRuntimeTelemetry(withUrl, NOW).ok, false);
  assert.equal(parseRuntimeTelemetry(withError, NOW).ok, false);
});

test('telemetry rejects stale clocks, impossible percentiles and unbounded counters', () => {
  assert.equal(parseRuntimeTelemetry(payload('client_stale1', NOW - 86_400_001), NOW).ok, false);
  assert.equal(parseRuntimeTelemetry({
    ...payload(),
    metrics: { ...payload().metrics, inferenceLatency: { p50: 90, p95: 20, samples: 5 } },
  }, NOW).ok, false);
  assert.equal(parseRuntimeTelemetry({
    ...payload(),
    metrics: { ...payload().metrics, reconnectCount: 1_000_000_001 },
  }, NOW).ok, false);
});

test('store rate-limits each client atomically and keeps only its newest snapshot', async () => {
  const database = createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
  try {
    const first = parseRuntimeTelemetry(payload(), NOW);
    const newer = parseRuntimeTelemetry(payload('client_12345678', NOW + 20_000), NOW + 20_000);
    assert.ok(first.ok && newer.ok);
    if (!first.ok || !newer.ok) return;
    assert.equal(await storeRuntimeTelemetry(database, first.value, NOW), 'stored');
    assert.equal(await storeRuntimeTelemetry(database, newer.value, NOW + 1_000), 'rate_limited');
    assert.equal(await storeRuntimeTelemetry(database, newer.value, NOW + 20_000), 'stored');
    const stored = await readRuntimeTelemetry(database);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].observedAt, NOW + 20_000);
  } finally {
    database.close();
  }
});

test('store retention remains bounded even when a caller rotates client ids', async () => {
  const database = createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
  try {
    for (let index = 0; index < TELEMETRY_RETENTION_LIMIT + 3; index += 1) {
      const parsed = parseRuntimeTelemetry(payload(`client_${String(index).padStart(8, '0')}`, NOW + index), NOW + index);
      assert.ok(parsed.ok);
      if (parsed.ok) await storeRuntimeTelemetry(database, parsed.value, NOW + index);
    }
    const stored = await readRuntimeTelemetry(database);
    assert.equal(stored.length, TELEMETRY_RETENTION_LIMIT);
    assert.equal(stored[0].clientId, `client_${String(TELEMETRY_RETENTION_LIMIT + 2).padStart(8, '0')}`);
  } finally {
    database.close();
  }
});
