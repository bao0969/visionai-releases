import path from 'node:path';
import { createDatabaseAdapter, type DatabaseAdapter, type DatabaseValue } from '../db/adapter.ts';

export const TELEMETRY_MIN_INTERVAL_MS = 15_000;
export const TELEMETRY_RETENTION_LIMIT = 100;

const SOURCES = ['browser', 'electron'] as const;
const CAMERA_SOURCES = ['webcam', 'imou', 'rtsp', 'unknown'] as const;
const CAMERA_STATES = ['stopped', 'connecting', 'connected', 'reconnecting', 'error', 'unavailable'] as const;
const BACKENDS = ['webgpu', 'wasm', 'cpu', 'unknown'] as const;
const MODEL_STATES = ['idle', 'loading', 'ready', 'error', 'unavailable'] as const;

type Percentiles = Readonly<{ p50: number; p95: number; samples: number }>;

export type RuntimeTelemetry = Readonly<{
  version: 1;
  clientId: string;
  source: (typeof SOURCES)[number];
  observedAt: number;
  cameraSource: (typeof CAMERA_SOURCES)[number];
  cameraState: (typeof CAMERA_STATES)[number];
  lastFrameAt: number | null;
  fps: number | null;
  inferenceFps: number | null;
  inferenceLatency: Percentiles | null;
  detectorBackend: (typeof BACKENDS)[number];
  modelLoadStatus: (typeof MODEL_STATES)[number];
  modelLoadDurationMs: number | null;
  droppedFrames: number;
  reconnectCount: number;
  rtspFailures: number;
  ffmpegFailures: number;
  alertPipelineLatency: Percentiles | null;
  telegramDeliveryFailures: number;
  appVersion: string | null;
}>;

export type StoredRuntimeTelemetry = RuntimeTelemetry & Readonly<{ receivedAt: number }>;
export type TelemetryParseResult =
  | Readonly<{ ok: true; value: RuntimeTelemetry }>
  | Readonly<{ ok: false; reason: string }>;

const TOP_LEVEL_KEYS = new Set(['version', 'clientId', 'source', 'observedAt', 'metrics']);
const METRIC_KEYS = new Set([
  'cameraSource', 'cameraState', 'lastFrameAt', 'fps', 'inferenceFps', 'inferenceLatency',
  'detectorBackend', 'modelLoadStatus', 'modelLoadDurationMs', 'droppedFrames', 'reconnectCount',
  'rtspFailures', 'ffmpegFailures', 'alertPipelineLatency', 'telegramDeliveryFailures', 'appVersion',
]);
const PERCENTILE_KEYS = new Set(['p50', 'p95', 'samples']);

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function exactKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>) {
  return Object.keys(value).every((key) => allowed.has(key));
}

function enumeration<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && allowed.includes(value as T) ? value as T : null;
}

function boundedNumber(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

function boundedInteger(value: unknown, min: number, max: number): number | null {
  const number = boundedNumber(value, min, max);
  return number !== null && Number.isSafeInteger(number) ? number : null;
}

function nullableNumber(value: unknown, min: number, max: number): number | null | undefined {
  if (value === null) return null;
  return boundedNumber(value, min, max) ?? undefined;
}

function percentiles(value: unknown): Percentiles | null | undefined {
  if (value === null) return null;
  const item = record(value);
  if (!item || !exactKeys(item, PERCENTILE_KEYS)) return undefined;
  const p50 = boundedNumber(item.p50, 0, 600_000);
  const p95 = boundedNumber(item.p95, 0, 600_000);
  const samples = boundedInteger(item.samples, 1, 100_000);
  if (p50 === null || p95 === null || samples === null || p95 < p50) return undefined;
  return { p50, p95, samples };
}

/** Strict, allow-list validation. The payload has no free-form camera names,
 * URLs, error strings or frames, so credentials cannot accidentally hitch a
 * ride in telemetry. */
export function parseRuntimeTelemetry(input: unknown, now = Date.now()): TelemetryParseResult {
  const body = record(input);
  if (!body || !exactKeys(body, TOP_LEVEL_KEYS)) return { ok: false, reason: 'Telemetry không đúng cấu trúc.' };
  const metrics = record(body.metrics);
  if (!metrics || !exactKeys(metrics, METRIC_KEYS)) return { ok: false, reason: 'Metrics không đúng cấu trúc.' };

  const clientId = typeof body.clientId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.clientId)
    ? body.clientId
    : null;
  const source = enumeration(body.source, SOURCES);
  const observedAt = boundedInteger(body.observedAt, now - 86_400_000, now + 300_000);
  const cameraSource = enumeration(metrics.cameraSource, CAMERA_SOURCES);
  const cameraState = enumeration(metrics.cameraState, CAMERA_STATES);
  const detectorBackend = enumeration(metrics.detectorBackend, BACKENDS);
  const modelLoadStatus = enumeration(metrics.modelLoadStatus, MODEL_STATES);
  const lastFrameAt = metrics.lastFrameAt === null
    ? null
    : boundedInteger(metrics.lastFrameAt, now - 86_400_000, now + 300_000);
  const fps = nullableNumber(metrics.fps, 0, 240);
  const inferenceFps = nullableNumber(metrics.inferenceFps, 0, 240);
  const inferenceLatency = percentiles(metrics.inferenceLatency);
  const modelLoadDurationMs = nullableNumber(metrics.modelLoadDurationMs, 0, 600_000);
  const droppedFrames = boundedInteger(metrics.droppedFrames, 0, 1_000_000_000);
  const reconnectCount = boundedInteger(metrics.reconnectCount, 0, 1_000_000_000);
  const rtspFailures = boundedInteger(metrics.rtspFailures, 0, 1_000_000_000);
  const ffmpegFailures = boundedInteger(metrics.ffmpegFailures, 0, 1_000_000_000);
  const alertPipelineLatency = percentiles(metrics.alertPipelineLatency);
  const telegramDeliveryFailures = boundedInteger(metrics.telegramDeliveryFailures, 0, 1_000_000_000);
  const appVersion = metrics.appVersion === null
    ? null
    : typeof metrics.appVersion === 'string' && /^[A-Za-z0-9._+-]{1,40}$/.test(metrics.appVersion)
      ? metrics.appVersion
      : undefined;

  if (
    body.version !== 1 || !clientId || !source || observedAt === null || !cameraSource || !cameraState
    || !detectorBackend || !modelLoadStatus || lastFrameAt === null && metrics.lastFrameAt !== null
    || fps === undefined || inferenceFps === undefined || inferenceLatency === undefined
    || modelLoadDurationMs === undefined || droppedFrames === null || reconnectCount === null
    || rtspFailures === null || ffmpegFailures === null || alertPipelineLatency === undefined
    || telegramDeliveryFailures === null || appVersion === undefined
  ) return { ok: false, reason: 'Telemetry chứa giá trị không hợp lệ.' };

  return {
    ok: true,
    value: {
      version: 1, clientId, source, observedAt, cameraSource, cameraState, lastFrameAt,
      fps, inferenceFps, inferenceLatency, detectorBackend, modelLoadStatus, modelLoadDurationMs,
      droppedFrames, reconnectCount, rtspFailures, ffmpegFailures, alertPipelineLatency,
      telegramDeliveryFailures, appVersion,
    },
  };
}

// One schema attempt per adapter, shared by concurrent first requests. A failed
// attempt is removed so a transient database outage can recover on the next call.
const schemaReady = new WeakMap<DatabaseAdapter, Promise<void>>();

export async function migrateRuntimeTelemetry(database: DatabaseAdapter) {
  const ready = schemaReady.get(database);
  if (ready) return ready;
  const attempt = database.batch([
    { sql: `CREATE TABLE IF NOT EXISTS runtime_telemetry (
      client_id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      observed_at INTEGER NOT NULL,
      received_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    )` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_runtime_telemetry_received ON runtime_telemetry(received_at DESC, client_id DESC)' },
  ]).then(() => undefined).catch((error) => {
    if (schemaReady.get(database) === attempt) schemaReady.delete(database);
    throw error;
  });
  schemaReady.set(database, attempt);
  return attempt;
}

function serialize(snapshot: RuntimeTelemetry) {
  const {
    version, clientId, source, observedAt,
    cameraSource, cameraState, lastFrameAt, fps, inferenceFps, inferenceLatency,
    detectorBackend, modelLoadStatus, modelLoadDurationMs, droppedFrames,
    reconnectCount, rtspFailures, ffmpegFailures, alertPipelineLatency,
    telegramDeliveryFailures, appVersion,
  } = snapshot;
  return JSON.stringify({
    version, clientId, source, observedAt,
    metrics: {
      cameraSource, cameraState, lastFrameAt, fps, inferenceFps, inferenceLatency,
      detectorBackend, modelLoadStatus, modelLoadDurationMs, droppedFrames,
      reconnectCount, rtspFailures, ffmpegFailures, alertPipelineLatency,
      telegramDeliveryFailures, appVersion,
    },
  });
}

export async function storeRuntimeTelemetry(
  database: DatabaseAdapter,
  snapshot: RuntimeTelemetry,
  receivedAt = Date.now(),
): Promise<'stored' | 'rate_limited'> {
  await migrateRuntimeTelemetry(database);
  const args: DatabaseValue[] = [
    snapshot.clientId, snapshot.source, snapshot.observedAt, receivedAt, serialize(snapshot),
    receivedAt - TELEMETRY_MIN_INTERVAL_MS,
  ];
  const [write] = await database.batch([
    {
      sql: `INSERT INTO runtime_telemetry (client_id, source, observed_at, received_at, payload)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(client_id) DO UPDATE SET
          source = excluded.source,
          observed_at = excluded.observed_at,
          received_at = excluded.received_at,
          payload = excluded.payload
        WHERE runtime_telemetry.received_at <= ?`,
      args,
    },
    {
      sql: `DELETE FROM runtime_telemetry WHERE client_id NOT IN (
        SELECT client_id FROM runtime_telemetry
        ORDER BY received_at DESC, client_id DESC LIMIT ${TELEMETRY_RETENTION_LIMIT}
      )`,
    },
  ]);
  return write.rowsAffected > 0 ? 'stored' : 'rate_limited';
}

export async function readRuntimeTelemetry(database: DatabaseAdapter): Promise<StoredRuntimeTelemetry[]> {
  await migrateRuntimeTelemetry(database);
  const result = await database.execute({
    sql: `SELECT payload, received_at FROM runtime_telemetry
      ORDER BY received_at DESC, client_id DESC LIMIT ${TELEMETRY_RETENTION_LIMIT}`,
  });
  const snapshots: StoredRuntimeTelemetry[] = [];
  for (const row of result.rows) {
    try {
      const parsed = parseRuntimeTelemetry(JSON.parse(String(row.payload)), Number(row.received_at));
      if (parsed.ok) snapshots.push({ ...parsed.value, receivedAt: Number(row.received_at) });
    } catch {
      // A corrupt legacy row is omitted; diagnostics must remain usable so it
      // can reveal the rest of the system state.
    }
  }
  return snapshots;
}

let sharedDatabase: DatabaseAdapter | undefined;
let sharedDatabasePromise: Promise<DatabaseAdapter> | undefined;

export async function runtimeTelemetryDatabase(): Promise<DatabaseAdapter> {
  if (sharedDatabasePromise) return sharedDatabasePromise;
  const attempt = (async () => {
    const filename = process.env.VISIONAI_TELEMETRY_DB || path.join(process.cwd(), 'data', 'telemetry.db');
    sharedDatabase = createDatabaseAdapter({ localFilename: filename });
    await migrateRuntimeTelemetry(sharedDatabase);
    return sharedDatabase;
  })();
  sharedDatabasePromise = attempt.catch((error) => {
    sharedDatabase?.close();
    sharedDatabase = undefined;
    sharedDatabasePromise = undefined;
    throw error;
  });
  return sharedDatabasePromise;
}

export function closeRuntimeTelemetryForTests() {
  sharedDatabase?.close();
  sharedDatabase = undefined;
  sharedDatabasePromise = undefined;
}
