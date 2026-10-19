/**
 * Wi-Fi sensing over the network instead of USB.
 *
 * A paired ESP32-C6 posts its serial-protocol lines here in small batches, and
 * the signed-in dashboard reads them back and runs the same browser engine it
 * runs on Web Serial. The board then needs only a phone charger, so it can sit
 * where the sensing geometry wants it rather than where the USB cable reaches.
 *
 * Credentials: pairing mints a random device token that the dashboard hands to
 * the board over Web Serial once. Only its SHA-256 is stored; the token itself
 * is never shown, logged or kept by the server. The token can post sensor
 * lines for that one device and nothing else.
 *
 * Storage: batches live 10 minutes. A board only streams full batches while a
 * dashboard has read in the last minute; otherwise it sends a sparse heartbeat,
 * so an unwatched sensor costs a write every half minute, not every two seconds.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { createDatabaseAdapter, type DatabaseAdapter } from '../db/adapter.ts';
import { parseWifiProtocolLine } from '../../app/wifi-sensing-protocol.ts';
import { migrateWifiSensingMonitor } from './monitor.ts';
import { migrateWifiSensingCandidates } from './candidates.ts';

export const MAX_DEVICES = 5;
export const MAX_LINES_PER_BATCH = 30;
export const MAX_INGEST_BYTES = 32 * 1024;
export const BATCH_RETENTION_MS = 10 * 60 * 1000;
/** A board may post at most this often; it is asked for every 2 s. */
export const MIN_BATCH_INTERVAL_MS = 800;
/** A dashboard read within this window makes the board stream full batches. */
export const VIEWER_ACTIVE_MS = 60_000;
/** Reads refresh `last_viewed_at` at most this often, so polling is not a write. */
const VIEWED_WRITE_INTERVAL_MS = 20_000;
export const ACTIVE_INTERVAL_MS = 2_000;
export const IDLE_INTERVAL_MS = 15_000;
const MAX_BATCHES_PER_READ = 30;

const DEVICE_ID = /^esp-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export type DeviceSummary = Readonly<{
  id: string;
  createdAt: number;
  lastSeenAt: number | null;
  /** The last `status` line the board sent, already validated. */
  lastStatus: string | null;
}>;

export type StoredBatch = Readonly<{ id: number; receivedAt: number; lines: string[] }>;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function migrateWifiSensingRemote(database: DatabaseAdapter) {
  await database.batch([
    { sql: `CREATE TABLE IF NOT EXISTS wifi_sensing_devices (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER,
      last_batch_at INTEGER,
      last_viewed_at INTEGER,
      last_status TEXT
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS wifi_sensing_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    )` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_wifi_sensing_batches_device ON wifi_sensing_batches(device_id, id)' },
  ]);
  await migrateWifiSensingMonitor(database);
  await migrateWifiSensingCandidates(database);
}

/** Adapters whose tables are known to exist. Every request used to repeat the
 * three CREATE ... IF NOT EXISTS statements, an extra Turso round trip on each
 * 2 s ingest and each dashboard poll; a failed migration is not recorded, so it
 * is retried by the next call. */
const migrated = new WeakSet<DatabaseAdapter>();

async function ensureMigrated(database: DatabaseAdapter) {
  if (migrated.has(database)) return;
  await migrateWifiSensingRemote(database);
  migrated.add(database);
}

/** A pairing whose board never posted is dropped after this long. */
export const PENDING_PAIRING_TTL_MS = 60 * 60_000;

/** All paired boards have posted at least once and the cap is reached. */
export class DeviceCapacityError extends Error {
  constructor() {
    super(`Đã có ${MAX_DEVICES} board đang dùng. Huỷ ghép nối một board trước khi ghép board mới.`);
    this.name = 'DeviceCapacityError';
  }
}

/**
 * Never-used pairings to drop before adding one: every one past its hour, then
 * the oldest while the house is full. Evaluated inside the write transaction, so
 * a board whose first post lands meanwhile is no longer "never used".
 */
function staleDevicesQuery(now: number) {
  return {
    sql: `SELECT id FROM wifi_sensing_devices WHERE last_seen_at IS NULL AND (created_at < ? OR id IN (
      SELECT id FROM wifi_sensing_devices WHERE last_seen_at IS NULL ORDER BY created_at, id
      LIMIT MAX(0, (SELECT COUNT(*) FROM wifi_sensing_devices
        WHERE last_seen_at IS NOT NULL OR created_at >= ?) - ${MAX_DEVICES - 1}))
    )`,
    args: [now - PENDING_PAIRING_TTL_MS, now - PENDING_PAIRING_TTL_MS],
  };
}

/**
 * Creates a device and returns its token once.
 *
 * The device cap used to drop the oldest-created devices. Pairing mints the
 * device before the board acknowledges it, so every pairing that timed out or
 * was retried left a row behind, and five of them silently revoked the board
 * that was actually posting: it then got 401 on every post for good. Now a board
 * that has posted is never removed here. Pairings that never posted are dropped
 * after an hour (and refused at authentication after it), and first when room
 * is needed; with five boards in use the request is refused instead. Choosing,
 * deleting and inserting happen in one transaction, so two pairings at once
 * cannot exceed the cap and a first post cannot be deleted under it.
 */
export async function createDevice(database: DatabaseAdapter, now = Date.now()) {
  await ensureMigrated(database);
  // randomBytes' ambient type differs between runtimes; normalize to Buffer before encoding (as lib/media-ticket.ts does).
  const id = `esp-${Buffer.from(randomBytes(6)).toString('hex')}`;
  const token = Buffer.from(randomBytes(32)).toString('base64url');
  const stale = staleDevicesQuery(now);
  const results = await database.batch([
    ...['wifi_sensing_batches', 'wifi_sensing_events', 'wifi_sensing_monitor'].map(table => ({
      sql: `DELETE FROM ${table} WHERE device_id IN (${stale.sql})`, args: stale.args,
    })),
    { sql: `DELETE FROM wifi_sensing_devices WHERE id IN (${stale.sql})`, args: stale.args },
    {
      sql: `INSERT INTO wifi_sensing_devices (id, token_hash, created_at)
        SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM wifi_sensing_devices) < ${MAX_DEVICES}`,
      args: [id, hashToken(token), now],
    },
  ]);
  if (results.at(-1)!.rowsAffected === 0) throw new DeviceCapacityError();
  return { id, token };
}

/** What ingestBatch needs to know about a device before it writes. */
export type DeviceIngestState = Readonly<{ lastBatchAt: unknown; lastViewedAt: unknown;
  /** The board's monitor row, when it has one (lib/wifi-sensing/monitor.ts). */
  monitorEnabled?: unknown; monitorArmed?: unknown; fullRateUntil?: unknown }>;

/** The device's ingest state when the id is well formed and its stored hash
 * matches the token, else null. Read in the same query as the hash so a board
 * post costs one round trip less. */
export async function authenticateDeviceForIngest(
  database: DatabaseAdapter,
  id: string,
  token: string,
  now = Date.now(),
): Promise<DeviceIngestState | null> {
  if (!DEVICE_ID.test(id) || !TOKEN.test(token)) return null;
  await ensureMigrated(database);
  const result = await database.execute({
    sql: `SELECT d.token_hash, d.created_at, d.last_seen_at, d.last_batch_at, d.last_viewed_at,
      m.enabled AS monitor_enabled, m.armed AS monitor_armed, m.full_rate_until
      FROM wifi_sensing_devices d LEFT JOIN wifi_sensing_monitor m ON m.device_id = d.id WHERE d.id = ?`,
    args: [id],
  });
  const row = result.rows[0];
  const stored = row?.token_hash;
  if (typeof stored !== 'string' || stored.length !== 64) return null;
  if (!timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(hashToken(token), 'hex'))) return null;
  // A pairing whose board never posted within the hour has expired, whether or
  // not a later pairing has deleted its row yet.
  if ((row.last_seen_at === null || row.last_seen_at === undefined) && now - Number(row.created_at) > PENDING_PAIRING_TTL_MS) return null;
  return { lastBatchAt: row.last_batch_at, lastViewedAt: row.last_viewed_at,
    monitorEnabled: row.monitor_enabled, monitorArmed: row.monitor_armed, fullRateUntil: row.full_rate_until };
}

/** True only for a well-formed id whose stored hash matches the token. */
export async function authenticateDevice(database: DatabaseAdapter, id: string, token: string, now = Date.now()) {
  return (await authenticateDeviceForIngest(database, id, token, now)) !== null;
}

export type IngestParse =
  | Readonly<{ ok: true; lines: string[]; status: string | null }>
  | Readonly<{ ok: false; reason: string }>;

/**
 * Accepts `{ "lines": [ ...serial protocol lines ] }`. Every line must parse as a
 * protocol-v1 packet with the same strict parser the browser uses; logs,
 * unknown types and anything malformed are dropped, never stored.
 */
export function parseIngestBody(body: unknown): IngestParse {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, reason: 'Body không đúng cấu trúc.' };
  const keys = Object.keys(body);
  const lines = (body as { lines?: unknown }).lines;
  if (keys.length !== 1 || !Array.isArray(lines) || lines.length > MAX_LINES_PER_BATCH) {
    return { ok: false, reason: 'Body phải là {"lines": [...]} với tối đa 30 dòng.' };
  }
  const accepted: string[] = [];
  let status: string | null = null;
  for (const line of lines) {
    if (typeof line !== 'string') continue;
    const result = parseWifiProtocolLine(line);
    if (result.kind !== 'packet') continue;
    const normalized = JSON.stringify(JSON.parse(line.trim()));
    accepted.push(normalized);
    if (result.packet.type === 'status') status = normalized;
  }
  return { ok: true, lines: accepted, status };
}

export type IngestOutcome = Readonly<{ result: 'stored' | 'heartbeat' | 'rate_limited'; active: boolean }>;

/**
 * Stores a batch when a dashboard is watching; otherwise only refreshes the
 * device's last-seen time and status. Enforces the per-device post interval.
 */
export async function ingestBatch(
  database: DatabaseAdapter,
  deviceId: string,
  parsed: Readonly<{ lines: string[]; status: string | null }>,
  now = Date.now(),
  /** From authenticateDeviceForIngest in the same request; read here when absent. */
  known?: DeviceIngestState,
): Promise<IngestOutcome> {
  await ensureMigrated(database);
  let device = known;
  if (!device) {
    const row = (await database.execute({
      sql: 'SELECT last_batch_at, last_viewed_at FROM wifi_sensing_devices WHERE id = ?',
      args: [deviceId],
    })).rows[0];
    device = row ? { lastBatchAt: row.last_batch_at, lastViewedAt: row.last_viewed_at } : undefined;
  }
  if (!device) return { result: 'rate_limited', active: false };
  const active = typeof device.lastViewedAt === 'number' || typeof device.lastViewedAt === 'bigint'
    ? now - Number(device.lastViewedAt) <= VIEWER_ACTIVE_MS
    : false;
  const lastBatchAt = device.lastBatchAt === null || device.lastBatchAt === undefined ? null : Number(device.lastBatchAt);
  if (lastBatchAt !== null && now - lastBatchAt < MIN_BATCH_INTERVAL_MS) return { result: 'rate_limited', active };
  if (!active || parsed.lines.length === 0) {
    await database.execute({
      sql: 'UPDATE wifi_sensing_devices SET last_seen_at = ?, last_batch_at = ?, last_status = COALESCE(?, last_status) WHERE id = ?',
      args: [now, now, parsed.status, deviceId],
    });
    return { result: 'heartbeat', active };
  }
  await database.batch([
    { sql: 'INSERT INTO wifi_sensing_batches (device_id, received_at, payload) VALUES (?, ?, ?)', args: [deviceId, now, JSON.stringify(parsed.lines)] },
    { sql: 'DELETE FROM wifi_sensing_batches WHERE received_at < ?', args: [now - BATCH_RETENTION_MS] },
    {
      sql: 'UPDATE wifi_sensing_devices SET last_seen_at = ?, last_batch_at = ?, last_status = COALESCE(?, last_status) WHERE id = ?',
      args: [now, now, parsed.status, deviceId],
    },
  ]);
  return { result: 'stored', active };
}

export async function listDevices(database: DatabaseAdapter): Promise<DeviceSummary[]> {
  await ensureMigrated(database);
  const result = await database.execute({
    sql: 'SELECT id, created_at, last_seen_at, last_status FROM wifi_sensing_devices ORDER BY COALESCE(last_seen_at, created_at) DESC',
  });
  return result.rows.map(row => ({
    id: String(row.id),
    createdAt: Number(row.created_at),
    lastSeenAt: row.last_seen_at === null || row.last_seen_at === undefined ? null : Number(row.last_seen_at),
    lastStatus: typeof row.last_status === 'string' ? row.last_status : null,
  }));
}

/**
 * Batches after the cursor, oldest first. Marks the device as watched (at most
 * every 20 s) so the board switches to full-rate batches.
 */
export async function readBatches(database: DatabaseAdapter, deviceId: string, afterId: number, now = Date.now()) {
  if (!DEVICE_ID.test(deviceId) || !Number.isSafeInteger(afterId) || afterId < 0) return null;
  await ensureMigrated(database);
  // One round trip per dashboard poll instead of two or three. The UPDATE's own
  // condition keeps it to at most one real write per VIEWED_WRITE_INTERVAL_MS.
  const [, deviceResult, batchResult] = await database.batch([
    {
      sql: `UPDATE wifi_sensing_devices SET last_viewed_at = ?
        WHERE id = ? AND (last_viewed_at IS NULL OR last_viewed_at <= ?)`,
      args: [now, deviceId, now - VIEWED_WRITE_INTERVAL_MS],
    },
    { sql: 'SELECT last_seen_at, last_status FROM wifi_sensing_devices WHERE id = ?', args: [deviceId] },
    {
      sql: `SELECT id, received_at, payload FROM wifi_sensing_batches
        WHERE device_id = ? AND id > ? AND received_at >= ? ORDER BY id ASC LIMIT ${MAX_BATCHES_PER_READ}`,
      args: [deviceId, afterId, now - BATCH_RETENTION_MS],
    },
  ]);
  const device = deviceResult.rows[0];
  if (!device) return null;
  const rows = batchResult.rows;
  const batches: StoredBatch[] = [];
  for (const row of rows) {
    try {
      const lines = JSON.parse(String(row.payload));
      if (Array.isArray(lines)) batches.push({ id: Number(row.id), receivedAt: Number(row.received_at), lines: lines.filter(line => typeof line === 'string') });
    } catch {
      // A corrupt row is skipped; the stream must keep flowing.
    }
  }
  return {
    batches,
    lastSeenAt: device.last_seen_at === null || device.last_seen_at === undefined ? null : Number(device.last_seen_at),
    lastStatus: typeof device.last_status === 'string' ? device.last_status : null,
  };
}

export async function deleteDevice(database: DatabaseAdapter, deviceId: string) {
  if (!DEVICE_ID.test(deviceId)) return false;
  await ensureMigrated(database);
  const [, , , removed] = await database.batch([
    { sql: 'DELETE FROM wifi_sensing_batches WHERE device_id = ?', args: [deviceId] },
    { sql: 'DELETE FROM wifi_sensing_events WHERE device_id = ?', args: [deviceId] },
    { sql: 'DELETE FROM wifi_sensing_monitor WHERE device_id = ?', args: [deviceId] },
    { sql: 'DELETE FROM wifi_sensing_devices WHERE id = ?', args: [deviceId] },
  ]);
  return removed.rowsAffected > 0;
}

let sharedDatabase: DatabaseAdapter | undefined;
let sharedDatabasePromise: Promise<DatabaseAdapter> | undefined;

export async function wifiSensingDatabase(): Promise<DatabaseAdapter> {
  if (sharedDatabasePromise) return sharedDatabasePromise;
  const attempt = (async () => {
    const filename = process.env.VISIONAI_WIFI_SENSING_DB || path.join(process.cwd(), 'data', 'wifi-sensing.db');
    sharedDatabase = createDatabaseAdapter({ localFilename: filename });
    await ensureMigrated(sharedDatabase);
    return sharedDatabase;
  })();
  // Never cache a rejection: one transient outage would otherwise pin this instance.
  sharedDatabasePromise = attempt.catch((error) => {
    sharedDatabase?.close();
    sharedDatabase = undefined;
    sharedDatabasePromise = undefined;
    throw error;
  });
  return sharedDatabasePromise;
}

export function closeWifiSensingDatabaseForTests() {
  sharedDatabase?.close();
  sharedDatabase = undefined;
  sharedDatabasePromise = undefined;
}
