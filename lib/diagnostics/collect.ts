/**
 * What the server can honestly say about itself.
 *
 * `/api/health` is public, so it is deliberately coarse: status, backend kind, a
 * short SHA. That is the right shape for an uptime monitor and the wrong shape
 * for someone asking why an alert never arrived.
 *
 * This collects the detail, for an authenticated caller only. The rule it
 * follows throughout: report *shape and state*, never *values*. Whether Telegram
 * is configured, never the bot token. Which database backend, never the URL.
 * Which model hash, which is public in the manifest anyway. Nothing here reads a
 * secret and nothing here echoes one, so there is no redaction step to forget —
 * the values simply never enter the payload.
 *
 * ## What is deliberately absent
 *
 * Camera state, inference latency, dropped frames and RTSP reconnect counts are
 * in the original request for this endpoint, and they are not here, because the
 * server does not know them. Detection runs in the browser; RTSP runs in the
 * Electron main process. Neither reports to this deployment. Inventing
 * plausible-looking numbers for them would be worse than their absence, so the
 * response names them explicitly as unavailable and says why. Collecting them
 * for real needs a telemetry ingest path that does not exist yet.
 */

import { createDatabaseAdapter, type DatabaseAdapter } from '../db/adapter.ts';
import { telegramConfigured } from '../notify.ts';
import {
  getSearchHistoryLimit,
  getSnapshotMaxBytes,
  getVideoEventDedupSeconds,
  getVideoEventLimit,
  getVideoEventSnapshotLimit,
} from '../video-search/event-store.ts';
import { redactSecrets } from '../redact.ts';

export type DatabaseDiagnostics = Readonly<{
  reachable: boolean;
  backend: 'local' | 'turso' | 'unknown';
  /** Round trip for one trivial statement. Null when the check failed. */
  latencyMs: number | null;
  /** Present only on failure, and passed through the secret redactor first. */
  failure?: string;
  tables?: Readonly<Record<string, number>>;
}>;

export type ModelDiagnostics = Readonly<{
  key: string;
  published: boolean;
  url: string;
  /** Public in the manifest; included so an operator can tell which weights a
   * deployment is serving without shelling into it. */
  sha256: string | null;
  inputSize: number;
  classCount: number;
  threshold: number;
}>;

export type UnavailableMetric = Readonly<{ metric: string; reason: string }>;

export type Diagnostics = Readonly<{
  status: 'ok' | 'degraded';
  commit: string | null;
  region: string | null;
  checkedAt: string;
  database: DatabaseDiagnostics;
  models: readonly ModelDiagnostics[];
  retention: Readonly<Record<string, number>>;
  alerting: Readonly<{ telegramConfigured: boolean }>;
  unavailable: readonly UnavailableMetric[];
}>;

/** Counting rows costs a query each, so this is a short, fixed list rather than
 * a scan of the schema: a diagnostics call must not become the slowest thing
 * touching the database. */
const COUNTED_TABLES = ['alerts', 'video_events', 'search_history', 'login_failures'] as const;

/** Metrics the request for this endpoint asked for that this process genuinely
 * cannot observe. Stated rather than silently omitted. */
const NOT_OBSERVABLE: readonly UnavailableMetric[] = Object.freeze([
  Object.freeze({
    metric: 'camera_state',
    reason: 'RTSP chạy trong tiến trình Electron trên máy người dùng, không báo về deployment này.',
  }),
  Object.freeze({
    metric: 'rtsp_reconnect_count',
    reason: 'Chỉ tồn tại trong app desktop; chưa có đường gửi telemetry về server.',
  }),
  Object.freeze({
    metric: 'last_inference_at',
    reason: 'Inference chạy trong trình duyệt bằng ONNX Runtime Web, không gọi tới server.',
  }),
  Object.freeze({
    metric: 'inference_latency',
    reason: 'Đo trong trình duyệt; chưa có đường gửi telemetry về server.',
  }),
  Object.freeze({
    metric: 'dropped_frames',
    reason: 'Đo trong trình duyệt; chưa có đường gửi telemetry về server.',
  }),
  Object.freeze({
    metric: 'alert_delivery_result',
    reason: 'Chưa lưu kết quả gửi Telegram theo từng cảnh báo; hiện chỉ biết đã cấu hình hay chưa.',
  }),
]);

function secretValues() {
  return [process.env.TURSO_DATABASE_URL, process.env.TURSO_AUTH_TOKEN];
}

/** Errors from the database client can quote the URL or the token back at us,
 * and this string reaches an HTTP response. */
function safeFailure(error: unknown): string {
  const raw = error instanceof Error
    ? (error.cause instanceof Error ? error.cause.message : error.message)
    : String(error);
  return redactSecrets(raw, secretValues());
}

async function countRows(database: DatabaseAdapter): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of COUNTED_TABLES) {
    try {
      // Table names are from the frozen list above, never from a caller.
      const result = await database.execute({ sql: `SELECT COUNT(*) AS n FROM ${table}` });
      const value = Number(result.rows[0]?.n ?? 0);
      if (Number.isFinite(value)) counts[table] = value;
    } catch {
      // A table that does not exist in this deployment is not an error worth
      // failing the whole report for; it is simply absent from the counts.
    }
  }
  return counts;
}

export async function collectDatabaseDiagnostics(): Promise<DatabaseDiagnostics> {
  let database: DatabaseAdapter | undefined;
  const startedAt = Date.now();
  try {
    database = createDatabaseAdapter({ localFilename: ':memory:' });
    await database.execute({ sql: 'SELECT 1 AS ok' });
    const latencyMs = Date.now() - startedAt;
    return {
      reachable: true,
      backend: database.kind,
      latencyMs,
      tables: await countRows(database),
    };
  } catch (error) {
    return {
      reachable: false,
      backend: database?.kind ?? 'unknown',
      latencyMs: null,
      failure: safeFailure(error),
    };
  } finally {
    database?.close();
  }
}

type ManifestShape = Record<string, {
  url: string; classes: string[]; threshold: number; inputSize: number;
  published?: boolean; sha256?: string;
}>;

export function describeModels(manifest: ManifestShape): ModelDiagnostics[] {
  return Object.entries(manifest).map(([key, spec]) => ({
    key,
    published: spec.published !== false,
    url: spec.url,
    sha256: typeof spec.sha256 === 'string' && spec.sha256.length === 64 ? spec.sha256 : null,
    inputSize: spec.inputSize,
    classCount: spec.classes.length,
    threshold: spec.threshold,
  }));
}

export function retentionSettings(): Record<string, number> {
  return {
    videoEventLimit: getVideoEventLimit(),
    videoEventSnapshotLimit: getVideoEventSnapshotLimit(),
    searchHistoryLimit: getSearchHistoryLimit(),
    snapshotMaxBytes: getSnapshotMaxBytes(),
    videoEventDedupSeconds: getVideoEventDedupSeconds(),
  };
}

export async function collectDiagnostics(manifest: ManifestShape): Promise<Diagnostics> {
  const database = await collectDatabaseDiagnostics();
  return {
    status: database.reachable ? 'ok' : 'degraded',
    commit: process.env.VERCEL_GIT_COMMIT_SHA?.trim()?.slice(0, 12) ?? null,
    region: process.env.VERCEL_REGION ?? null,
    checkedAt: new Date().toISOString(),
    database,
    models: describeModels(manifest),
    retention: retentionSettings(),
    alerting: { telegramConfigured: telegramConfigured() },
    unavailable: NOT_OBSERVABLE,
  };
}
