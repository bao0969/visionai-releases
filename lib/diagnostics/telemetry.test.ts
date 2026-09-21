import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabaseAdapter } from '../db/adapter.ts';
import {
  parseRuntimeTelemetry,
  readRuntimeTelemetry,
  storeRuntimeTelemetry,
  TELEMETRY_RETENTION_LIMIT,
} from './telemetry.ts';

const NOW = Date.parse('2026-09-21T10:00:00.000Z');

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
  const withUrl = { ...payload(), rtspUrl: 'rtsp://user:password@example.invalid/live' };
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
