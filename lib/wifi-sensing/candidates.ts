/**
 * Boards that post but are refused, and the owner's one-click way to take one in.
 *
 * Production refused the real board with 401 on every post (seen in the request
 * logs on 2026-10-19, on the deployment from three days earlier too): its device
 * row was gone, most likely evicted by repeated pairing attempts, and nothing on
 * the dashboard said so. The board kept posting into a void, so Wi-Fi sensing
 * looked like a demo. Re-pairing needs the board on USB next to the dashboard.
 *
 * So a refused post that carries a well-formed id and token and at least one
 * valid protocol line is remembered as a candidate: the id, the SHA-256 of the
 * token (never the token), what firmware it says it runs, and when the server
 * saw it. The signed-in owner can then adopt it, which creates the device with
 * that hash, and the board's next post is accepted. Decided with Codex:
 *
 * - Identity is self-declared. Anything that can reach the endpoint can become
 *   a candidate; adoption needs the owner's click, and the worst it admits is a
 *   sender of forged CSI, which any paired token holder already is. Shown as
 *   "tự khai, chưa xác minh".
 * - Only ids that do not exist can be adopted. A token mismatch on an existing
 *   id is shown for diagnosis only; replacing a credential needs USB.
 * - The click is bound to an opaque handle that changes whenever the presented
 *   token changes, so a sender cannot swap the hash between listing and click.
 * - Writes are bounded: one per candidate per minute (enforced in the database),
 *   ten candidates kept, an hour without traffic expires one, and a shared
 *   budget across instances. The 401 the board receives is identical either way.
 * - Refused traffic is never fed to the monitor; an adopted board starts
 *   unarmed with no monitor state.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseAdapter } from '../db/adapter.ts';
import { parseWifiProtocolLine } from '../../app/wifi-sensing-protocol.ts';
import { MAX_DEVICES } from './remote-store.ts';

export const MAX_CANDIDATES = 10;
export const CANDIDATE_TTL_MS = 60 * 60_000;
/** A candidate's row is rewritten at most this often. */
export const CANDIDATE_WRITE_INTERVAL_MS = 60_000;
const DEVICE_ID = /^esp-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const HANDLE = /^[A-Za-z0-9_-]{22}$/;

export type CandidateReason = 'unknown_device' | 'token_mismatch';
export type Candidate = Readonly<{
  handle: string; deviceId: string; reason: CandidateReason; adoptable: boolean;
  firmwareVersion: string | null; firstAt: number; lastAt: number; attempts: number;
}>;

export async function migrateWifiSensingCandidates(database: DatabaseAdapter) {
  // Write reservations live apart from the candidates, so evicting a candidate
  // from the ten kept does not also forget that it was just written. Rows older
  // than the interval are pruned on every write, so it holds a minute at most.
  await database.execute({ sql: `CREATE TABLE IF NOT EXISTS wifi_sensing_candidate_writes (
    device_id TEXT PRIMARY KEY,
    written_at INTEGER NOT NULL,
    reservation TEXT NOT NULL
  )` });
  await database.execute({ sql: `CREATE TABLE IF NOT EXISTS wifi_sensing_candidates (
    device_id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL,
    handle TEXT NOT NULL,
    reason TEXT NOT NULL,
    firmware_version TEXT,
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL
  )` });
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** The firmware version a refused body claims, from a validated status or hello line. */
export function claimedFirmware(body: unknown): {
  valid: boolean; firmwareVersion: string | null; lines: number; firstProblem: string | null;
} {
  const lines = body && typeof body === 'object' && Array.isArray((body as { lines?: unknown }).lines)
    ? (body as { lines: unknown[] }).lines.slice(0, 30) : [];
  let valid = false;
  let firmwareVersion: string | null = null;
  // Why the first line that is not a packet was refused: a fixed parser
  // reason or a line kind, never the line itself.
  let firstProblem: string | null = Array.isArray((body as { lines?: unknown } | null)?.lines) ? null : 'no lines array';
  for (const line of lines) {
    if (typeof line !== 'string') { firstProblem ??= 'non-string line'; continue; }
    const result = parseWifiProtocolLine(line);
    if (result.kind !== 'packet') {
      firstProblem ??= result.kind === 'error' ? result.reason : result.kind === 'ignored' ? 'ignored type' : 'not JSON';
      continue;
    }
    valid = true;
    if (result.packet.type !== 'csi_features') firmwareVersion = result.packet.firmwareVersion.slice(0, 16);
  }
  return { valid, firmwareVersion, lines: lines.length, firstProblem };
}

export type RefusedPostOutcome = 'recorded' | 'cooldown' | 'bad-device-id' | 'bad-token' | 'no-protocol-lines';

/**
 * Remembers one refused post. Returns without writing for malformed ids or
 * tokens and for bodies with no valid protocol line, saying which. The route
 * answers 401 regardless.
 */
export async function recordRefusedPost(
  database: DatabaseAdapter,
  deviceId: string,
  token: string,
  body: unknown,
  now = Date.now(),
): Promise<RefusedPostOutcome> {
  if (!DEVICE_ID.test(deviceId)) return 'bad-device-id';
  if (!TOKEN.test(token)) return 'bad-token';
  const claimed = claimedFirmware(body);
  if (!claimed.valid) return 'no-protocol-lines';
  const tokenHash = hashToken(token);
  const handle = Buffer.from(randomBytes(16)).toString('base64url');
  const reservation = Buffer.from(randomBytes(12)).toString('base64url');
  const [, , upsert] = await database.batch([
    { sql: 'DELETE FROM wifi_sensing_candidate_writes WHERE written_at <= ?', args: [now - CANDIDATE_WRITE_INTERVAL_MS] },
    {
      // The database is the rate limiter: one reservation per id per minute,
      // however many instances see the board.
      sql: `INSERT INTO wifi_sensing_candidate_writes (device_id, written_at, reservation) VALUES (?, ?, ?)
        ON CONFLICT(device_id) DO NOTHING`,
      args: [deviceId, now, reservation],
    },
    {
      sql: `INSERT INTO wifi_sensing_candidates (device_id, token_hash, handle, reason, firmware_version, first_at, last_at, attempts)
        SELECT ?, ?, ?, CASE WHEN EXISTS (SELECT 1 FROM wifi_sensing_devices WHERE id = ?) THEN 'token_mismatch' ELSE 'unknown_device' END,
          ?, ?, ?, 1
        WHERE EXISTS (SELECT 1 FROM wifi_sensing_candidate_writes WHERE device_id = ? AND reservation = ?)
        ON CONFLICT(device_id) DO UPDATE SET
          handle = CASE WHEN wifi_sensing_candidates.token_hash = excluded.token_hash THEN wifi_sensing_candidates.handle ELSE excluded.handle END,
          first_at = CASE WHEN wifi_sensing_candidates.token_hash = excluded.token_hash THEN wifi_sensing_candidates.first_at ELSE excluded.first_at END,
          token_hash = excluded.token_hash, reason = excluded.reason,
          firmware_version = COALESCE(excluded.firmware_version, wifi_sensing_candidates.firmware_version),
          last_at = excluded.last_at, attempts = wifi_sensing_candidates.attempts + 1`,
      args: [deviceId, tokenHash, handle, deviceId, claimed.firmwareVersion, now, now, deviceId, reservation],
    },
    { sql: 'DELETE FROM wifi_sensing_candidates WHERE last_at < ?', args: [now - CANDIDATE_TTL_MS] },
    {
      sql: `DELETE FROM wifi_sensing_candidates WHERE device_id NOT IN (
        SELECT device_id FROM wifi_sensing_candidates ORDER BY last_at DESC, device_id LIMIT ${MAX_CANDIDATES})`,
    },
  ]);
  return upsert.rowsAffected > 0 ? 'recorded' : 'cooldown';
}

export async function listCandidates(database: DatabaseAdapter, now = Date.now()): Promise<Candidate[]> {
  const rows = (await database.execute({
    sql: `SELECT c.*, EXISTS (SELECT 1 FROM wifi_sensing_devices d WHERE d.id = c.device_id) AS known
      FROM wifi_sensing_candidates c WHERE c.last_at >= ? ORDER BY c.last_at DESC LIMIT ${MAX_CANDIDATES}`,
    args: [now - CANDIDATE_TTL_MS],
  })).rows;
  return rows.map(row => ({
    handle: String(row.handle), deviceId: String(row.device_id),
    reason: Number(row.known) ? 'token_mismatch' : 'unknown_device',
    adoptable: !Number(row.known),
    firmwareVersion: typeof row.firmware_version === 'string' ? row.firmware_version : null,
    firstAt: Number(row.first_at), lastAt: Number(row.last_at), attempts: Number(row.attempts),
  }));
}

export type AdoptOutcome = 'adopted' | 'stale' | 'exists' | 'full';

/**
 * Adopts exactly the candidate the owner was shown: its handle, still fresh,
 * for an id that does not exist, while there is room. One transaction; the
 * device starts with no monitor state, so it is unarmed.
 */
export async function adoptCandidate(database: DatabaseAdapter, handle: string, now = Date.now()): Promise<AdoptOutcome> {
  if (!HANDLE.test(handle)) return 'stale';
  const candidate = (await database.execute({
    sql: 'SELECT device_id FROM wifi_sensing_candidates WHERE handle = ? AND last_at >= ?',
    args: [handle, now - CANDIDATE_TTL_MS],
  })).rows[0];
  if (!candidate) return 'stale';
  const deviceId = String(candidate.device_id);
  const [, , , inserted] = await database.batch([
    { sql: 'DELETE FROM wifi_sensing_monitor WHERE device_id = ? AND NOT EXISTS (SELECT 1 FROM wifi_sensing_devices WHERE id = ?)', args: [deviceId, deviceId] },
    { sql: 'DELETE FROM wifi_sensing_events WHERE device_id = ? AND NOT EXISTS (SELECT 1 FROM wifi_sensing_devices WHERE id = ?)', args: [deviceId, deviceId] },
    { sql: 'DELETE FROM wifi_sensing_batches WHERE device_id = ? AND NOT EXISTS (SELECT 1 FROM wifi_sensing_devices WHERE id = ?)', args: [deviceId, deviceId] },
    {
      sql: `INSERT INTO wifi_sensing_devices (id, token_hash, created_at)
        SELECT device_id, token_hash, ? FROM wifi_sensing_candidates
        WHERE handle = ? AND last_at >= ?
          AND NOT EXISTS (SELECT 1 FROM wifi_sensing_devices WHERE id = wifi_sensing_candidates.device_id)
          AND (SELECT COUNT(*) FROM wifi_sensing_devices) < ${MAX_DEVICES}`,
      args: [now, handle, now - CANDIDATE_TTL_MS],
    },
    {
      sql: `DELETE FROM wifi_sensing_candidates WHERE handle = ? AND EXISTS (
        SELECT 1 FROM wifi_sensing_devices d WHERE d.id = wifi_sensing_candidates.device_id AND d.token_hash = wifi_sensing_candidates.token_hash)`,
      args: [handle],
    },
  ]);
  if (inserted.rowsAffected > 0) return 'adopted';
  const exists = (await database.execute({ sql: 'SELECT 1 FROM wifi_sensing_devices WHERE id = ?', args: [deviceId] })).rows.length > 0;
  if (exists) return 'exists';
  const stillThere = (await database.execute({ sql: 'SELECT 1 FROM wifi_sensing_candidates WHERE handle = ?', args: [handle] })).rows.length > 0;
  return stillThere ? 'full' : 'stale';
}
