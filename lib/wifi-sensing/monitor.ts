/**
 * Wi-Fi sensing that runs without anyone watching.
 *
 * Until now the CSI engine only ran in an open dashboard tab: with no tab,
 * nothing was detected, nothing was recorded and nobody was told. Here the
 * server runs the same engine (app/wifi-sensing-engine.ts) on every post a
 * paired board makes, carries its state from one post to the next in the
 * database, and records what it concludes as events. While the owner has armed
 * a board, a confirmed motion episode also becomes an alert in the alert
 * history and a Telegram message.
 *
 * Decided with Codex (2026-10-19):
 * - Cadence. The ingest response asks a monitored board for full batches every
 *   10 s, every 4 s while armed and every 2 s while a dashboard watches.
 *   Firmware 0.6.0 keeps a 40-line drop-oldest queue and posts the oldest 30, so
 *   a 10 s post carries about 5 s of contiguous reports and a 4 s post all of
 *   them. At most two boards are monitored by default (Vercel Hobby budget:
 *   one board at 10 s is ~260 000 posts a month).
 * - Time. Packets keep the board's own uptime spacing, across posts too; one
 *   offset per boot maps uptime onto the server clock. Holes stay holes: the
 *   engine's rolling windows and votes restart after one.
 * - Alerts. One per motion episode: confirmed motion (about 2 s of MOTION
 *   reports in a row) after at least 2 minutes of observed quiet. Arming an occupied room
 *   waits for that quiet first. Missing data is not quiet.
 * - Delivery. The alert is committed with the state as a pending record and
 *   cleared only once delivered, so a failed Telegram send is retried by the
 *   next post rather than lost.
 * - Signal loss is derived when the state is read: a vanished board cannot
 *   make the server run.
 *
 * What it can and cannot see is the engine's: motion and walking near the
 * board/router path, not a person sitting perfectly still.
 */

import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter, DatabaseStatement } from '../db/adapter.ts';
import { addColumnIfMissing } from '../db/migrate.ts';
import { WifiSensingEngine, type SensingState } from '../../app/wifi-sensing-engine.ts';
import { parseWifiProtocolLine, type CsiPacket } from '../../app/wifi-sensing-protocol.ts';

export const MONITOR_INTERVAL_MS = 10_000;
export const ARMED_INTERVAL_MS = 4_000;
/** Boards monitored when nobody chose otherwise; more need the owner's say-so. */
export const MAX_DEFAULT_MONITORED = 2;
/** Observed stillness that ends a motion episode, and that arming waits for. */
export const EPISODE_QUIET_MS = 120_000;
/**
 * Consecutive MOTION reports (about 2 s) that confirm an episode. Swept with
 * scripts/score-wifi-monitor.ts at 2/5/10/15/25: at 2, single jitter bursts in
 * empty rooms alerted and then held the episode open over the real walk that
 * followed (BUET lab walks alerted 12/24); 10 gave 23/24 with no false alert
 * there; 15 and above lost public walks (espectre 9 -> 6 of 15).
 */
const CONFIRM_REPORTS = 10;
/** Even separate episodes alert at most this often per board. */
export const ALERT_COOLDOWN_MS = 5 * 60_000;
/** A board silent (or only heartbeating) this long reads as SIGNAL LOST. */
export const MONITOR_STALE_MS = 60_000;
/** Bounded full-rate trial: firmware 0.6.0 can send every report at 4 s. */
export const RECOGNITION_TRIAL_MS = 10 * 60_000;
export const EMPTY_ROOM_LEAVE_MS = 15_000;
/** The operator vouches only for the moments after leaving: a calibration that cannot start
 * this soon after (the board was offline) is an automatic estimate, not an empty reference. */
const EMPTY_ROOM_START_SLACK_MS = 10_000;
/** Reports are 200 ms apart; a longer step between two is a hole. */
const REPORT_GAP_MS = 1_500;
/**
 * Firmware 0.6.2 tags every line with a random per-boot id, which is then the
 * epoch key: a new id is a reboot, the same id with a `seq` already counted is
 * a replay, and an id the board has already moved on from is a late retry.
 *
 * Firmware 0.6.0 and 0.6.1 send no boot id, so a reboot is told from a
 * replayed post by its counters. A retry repeats reports at most ~25 s old (7 s
 * queue age plus two 8 s attempts); a reboot restarts both `seq` and uptime
 * from zero, and a board posts within minutes of booting. Uptime that went back
 * while `seq` still advanced is millis() wrapping (49.7 days). Anything else is
 * a replay. An identical early-boot batch replayed minutes later still passes
 * for a reboot there; only a boot id tells the two apart.
 */
const REPLAY_LAG_MS = 30_000;
const REBOOT_MAX_UPTIME_MS = 10 * 60_000;
/** A board that rebooted and stayed offline longer than the rule above allows
 * keeps posting "old" uptimes; once that has gone on this long, and its `seq`
 * has kept growing past the first such post (a replayed batch does not grow),
 * it is a live board on a new clock and its reports are taken again. */
const SUSTAINED_BEHIND_MS = 60_000;
/** The firmware numbers every line it emits from boot, about 6 a second (5
 * reports and a status). A rebooted board's `seq` therefore stays below this
 * rate times its uptime; a replay of reports taken just after a millis() wrap
 * carries the old, large `seq` with a tiny uptime and is not a reboot. */
const MAX_LINES_PER_SECOND = 8;
const plausibleBootSeq = (seq: number, timeMs: number) => seq <= (timeMs / 1000) * MAX_LINES_PER_SECOND + 100;
/** Undelivered alerts kept per board; episodes beyond this are not queued. */
const MAX_PENDING_ALERTS = 50;
/** How long one delivery owns the pending alerts before another may retry. */
export const ALERT_LEASE_MS = 30_000;
/** The board-to-server offset may relax this fast (crystal drift), never jump. */
const OFFSET_RELAX_PER_MS = 1e-4;
const EVENT_RETENTION_MS = 7 * 24 * 60 * 60_000;
const MAX_EVENTS_PER_DEVICE = 500;
export const MAX_EVENTS_PER_READ = 50;

export type MonitorEventKind = 'calibrated' | 'presence_start' | 'presence_end' | 'motion_start' | 'motion_end' | 'alert';

export type MonitorEvent = Readonly<{
  id?: number; deviceId: string; at: number; kind: MonitorEventKind;
  state: SensingState; motion: number; confidence: number;
}>;

export type MonitorSettings = Readonly<{ enabled: boolean; armed: boolean }>;
export type PendingAlert = Readonly<{ id: string; deviceId: string; at: number; state: SensingState; confidence: number }>;

export type MonitorSnapshot = Readonly<{
  deviceId: string; enabled: boolean; armed: boolean;
  /** Armed, but the room has not been still for 2 minutes yet, so nothing can alert. */
  waitingForQuiet: boolean;
  state: SensingState | null; presence: boolean; motion: number; confidence: number;
  lastMotionAt: number | null; lastAlertAt: number | null; updatedAt: number | null;
  calibrated: boolean; busyCalibration: boolean; autoRefinements: number;
  /** Why the last alert could not be delivered yet, if it could not. */
  alertError: string | null;
  fullRateUntil: number | null;
  emptyReferenceAt: number | null;
  calibrationAfter: number | null;
  /** Board report time mapped onto the server clock, rather than when its HTTP post arrived. */
  sensedAt: number | null;
}>;

/** What one run concluded, for the platform log (no ids or raw data). */
export type MonitorSummary = Readonly<{
  state: SensingState; presence: boolean; motion: number; reports: number; calibrated: boolean;
  busyCalibration: boolean; refinements: number; thresholds: ReturnType<WifiSensingEngine['thresholds']>;
}>;

export type MonitorOutcome = Readonly<{
  ran: boolean; settings: MonitorSettings; events: MonitorEvent[]; summary?: MonitorSummary;
}>;

export async function migrateWifiSensingMonitor(database: DatabaseAdapter) {
  await database.batch([
    { sql: `CREATE TABLE IF NOT EXISTS wifi_sensing_monitor (
      device_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      armed INTEGER NOT NULL DEFAULT 0,
      engine_state TEXT,
      last_seq INTEGER,
      last_time_ms INTEGER,
      clock_offset INTEGER,
      sensing_state TEXT,
      presence INTEGER NOT NULL DEFAULT 0,
      motion REAL NOT NULL DEFAULT 0,
      confidence REAL NOT NULL DEFAULT 0,
      moving_reports INTEGER NOT NULL DEFAULT 0,
      in_episode INTEGER NOT NULL DEFAULT 0,
      quiet_ms INTEGER NOT NULL DEFAULT 0,
      last_motion_at INTEGER,
      last_alert_at INTEGER,
      alert_pending TEXT,
      alert_lease_until INTEGER,
      alert_lease_owner TEXT,
      behind_since INTEGER,
      behind_seq INTEGER,
      boot_id INTEGER,
      prev_boot_id INTEGER,
      alert_error TEXT,
      busy INTEGER NOT NULL DEFAULT 0,
      refinements INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER,
      version INTEGER NOT NULL DEFAULT 0,
      revision TEXT
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS wifi_sensing_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      kind TEXT NOT NULL,
      state TEXT NOT NULL,
      motion REAL NOT NULL,
      confidence REAL NOT NULL
    )` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_wifi_sensing_events_device ON wifi_sensing_events(device_id, at DESC)' },
  ]);
  for (const [column, definition] of [['alert_lease_until', 'INTEGER'], ['alert_lease_owner', 'TEXT'], ['behind_since', 'INTEGER'], ['behind_seq', 'INTEGER'],
    ['boot_id', 'INTEGER'], ['prev_boot_id', 'INTEGER'], ['full_rate_until', 'INTEGER'], ['calibration_after', 'INTEGER']]) {
    await addColumnIfMissing(database, 'wifi_sensing_monitor', column, definition);
  }
}

type Row = Record<string, unknown>;
const num = (value: unknown) => typeof value === 'bigint' ? Number(value) : typeof value === 'number' && Number.isFinite(value) ? value : null;
const flag = (value: unknown) => num(value) === 1;

/** A board without a row is monitored and disarmed. */
export function settingsOf(enabled: unknown, armed: unknown): MonitorSettings {
  return { enabled: enabled === null || enabled === undefined ? true : flag(enabled), armed: flag(armed) };
}

async function loadRow(database: DatabaseAdapter, deviceId: string): Promise<Row | undefined> {
  return (await database.execute({ sql: 'SELECT * FROM wifi_sensing_monitor WHERE device_id = ?', args: [deviceId] })).rows[0];
}

export async function monitorSettings(database: DatabaseAdapter, deviceId: string): Promise<MonitorSettings> {
  const row = await loadRow(database, deviceId);
  return settingsOf(row?.enabled, row?.armed);
}

/** How often the board should post, given who is listening. */
export function postInterval(viewerActive: boolean, settings: MonitorSettings, viewerMs: number, idleMs: number,
  fullRateUntil: unknown = null, now = Date.now()) {
  if (viewerActive) return viewerMs;
  if (settings.enabled && (num(fullRateUntil) ?? 0) > now) return ARMED_INTERVAL_MS;
  if (settings.armed) return ARMED_INTERVAL_MS;
  return settings.enabled ? MONITOR_INTERVAL_MS : idleMs;
}

/**
 * Arms, disarms, or turns monitoring on or off. Arming starts in "waiting for
 * quiet": an occupied room arms only after 2 minutes without motion.
 * Returns null for a board that is not paired.
 */
export async function updateMonitorSettings(
  database: DatabaseAdapter,
  deviceId: string,
  change: Partial<MonitorSettings>,
): Promise<MonitorSettings | null> {
  const current = await monitorSettings(database, deviceId);
  let enabled = change.enabled ?? current.enabled;
  let armed = change.armed ?? current.armed;
  if (change.armed === true) enabled = true;
  if (change.enabled === false) armed = false;
  const arming = armed && !current.armed;
  const [inserted, updated] = await database.batch([
    {
      sql: `INSERT INTO wifi_sensing_monitor (device_id, enabled, armed)
        SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM wifi_sensing_devices WHERE id = ?)
        ON CONFLICT(device_id) DO NOTHING`,
      args: [deviceId, enabled ? 1 : 0, armed ? 1 : 0, deviceId],
    },
    {
      sql: `UPDATE wifi_sensing_monitor SET enabled = ?, armed = ?,
        in_episode = CASE WHEN ? THEN 1 ELSE in_episode END,
        quiet_ms = CASE WHEN ? THEN 0 ELSE quiet_ms END,
        alert_pending = CASE WHEN ? THEN alert_pending ELSE NULL END,
        alert_lease_until = CASE WHEN ? THEN alert_lease_until ELSE NULL END,
        alert_error = CASE WHEN ? THEN alert_error ELSE NULL END,
        version = version + 1
        WHERE device_id = ? AND EXISTS (SELECT 1 FROM wifi_sensing_devices WHERE id = ?)`,
      args: [enabled ? 1 : 0, armed ? 1 : 0, arming ? 1 : 0, arming ? 1 : 0, armed ? 1 : 0, armed ? 1 : 0, armed ? 1 : 0, deviceId, deviceId],
    },
  ]);
  if (inserted.rowsAffected === 0 && updated.rowsAffected === 0) return null;
  return { enabled, armed };
}

/** Operator-declared empty reference. Wait for them to leave; invalidate old in-flight runs.
 * This never arms a board or sends a notification. */
export async function startEmptyRoomCalibration(database: DatabaseAdapter, deviceId: string, now = Date.now()) {
  const row = await loadRow(database, deviceId);
  if (flag(row?.armed)) return 'armed' as const;
  await database.execute({
    sql: `INSERT INTO wifi_sensing_monitor (device_id, enabled, armed)
      SELECT ?, 1, 0 WHERE EXISTS (SELECT 1 FROM wifi_sensing_devices WHERE id = ?)
      ON CONFLICT(device_id) DO NOTHING`, args: [deviceId, deviceId],
  });
  const changed = await database.execute({
    sql: `UPDATE wifi_sensing_monitor SET engine_state = NULL, sensing_state = 'CALIBRATING',
      presence = 0, motion = 0, confidence = 0, moving_reports = 0, in_episode = 0, quiet_ms = 0,
      last_motion_at = NULL, busy = 0, refinements = 0, enabled = 1,
      calibration_after = ?, full_rate_until = ?, updated_at = ?, version = version + 1
      WHERE device_id = ? AND armed = 0`,
    args: [now + EMPTY_ROOM_LEAVE_MS, now + RECOGNITION_TRIAL_MS, now, deviceId],
  });
  return changed.rowsAffected ? 'started' as const : row ? 'armed' as const : 'missing' as const;
}

/** Capture motion against an occupied office background without claiming it is an empty room. */
export async function startRecognitionTrial(database: DatabaseAdapter, deviceId: string, now = Date.now()) {
  const row = await loadRow(database, deviceId);
  if (flag(row?.armed)) return 'armed' as const;
  await database.execute({
    sql: `INSERT INTO wifi_sensing_monitor (device_id, enabled, armed)
      SELECT ?, 1, 0 WHERE EXISTS (SELECT 1 FROM wifi_sensing_devices WHERE id = ?)
      ON CONFLICT(device_id) DO NOTHING`, args: [deviceId, deviceId],
  });
  const changed = await database.execute({
    sql: `UPDATE wifi_sensing_monitor SET enabled = 1, full_rate_until = ?, version = version + 1
      WHERE device_id = ? AND armed = 0`, args: [now + RECOGNITION_TRIAL_MS, deviceId],
  });
  return changed.rowsAffected ? 'started' as const : row ? 'armed' as const : 'missing' as const;
}

/**
 * Runs the engine over one accepted batch and commits state, events and any
 * new alert together. `lines` are the protocol lines parseIngestBody accepted;
 * `receivedAt` is the server time of the post.
 */
export async function runMonitor(
  database: DatabaseAdapter,
  deviceId: string,
  lines: readonly string[],
  receivedAt = Date.now(),
): Promise<MonitorOutcome> {
  const row = await loadRow(database, deviceId);
  const settings = settingsOf(row?.enabled, row?.armed);
  const packets = lines.flatMap(line => {
    const result = parseWifiProtocolLine(line);
    return result.kind === 'packet' && result.packet.type === 'csi_features' ? [result.packet] : [];
    // By sequence, not uptime: one boot's queue is in seq order even across a
    // millis() wrap, where sorting by uptime put the newest reports first.
  }).sort((a, b) => a.seq - b.seq);
  if (!settings.enabled || packets.length === 0) return { ran: false, settings, events: [] };

  let state: unknown = null;
  try { state = typeof row?.engine_state === 'string' ? JSON.parse(row.engine_state) : null; } catch { state = null; }
  const engine = WifiSensingEngine.fromState(state, receivedAt);
  let lastSeq = num(row?.last_seq);
  let lastTimeMs = num(row?.last_time_ms);
  let offset = num(row?.clock_offset);
  let movingReports = num(row?.moving_reports) ?? 0;
  let inEpisode = flag(row?.in_episode);
  let quietMs = num(row?.quiet_ms) ?? 0;
  let lastMotionAt = num(row?.last_motion_at);
  let lastAlertAt = num(row?.last_alert_at);
  let present = flag(row?.presence);
  let calibrated = engine.getBaseline() !== null;
  const updatedAt = num(row?.updated_at);
  let calibrationAfter = num(row?.calibration_after);
  const behindSince = num(row?.behind_since);
  const behindSeq = num(row?.behind_seq);
  let forceEpoch = behindSince !== null && behindSeq !== null && receivedAt - behindSince > SUSTAINED_BEHIND_MS;
  let bootId = num(row?.boot_id);
  let prevBootId = num(row?.prev_boot_id);
  let maxBehindSeq: number | null = null;
  let accepted = 0;
  let droppedBehind = 0;
  const newest = packets[packets.length - 1].timeMs;
  // The newest report cannot postdate its post; the smallest lag seen is the
  // best estimate of the true offset. It may relax slowly for crystal drift.
  const observed = receivedAt - newest;
  if (offset !== null && updatedAt !== null) offset += Math.max(0, receivedAt - updatedAt) * OFFSET_RELAX_PER_MS;
  // The uptime the board should be at now, if it kept running since the last post.
  const expectedUptime = offset === null ? null : receivedAt - offset;

  const events: MonitorEvent[] = [];
  let alert: PendingAlert | null = null;
  let reading: ReturnType<WifiSensingEngine['ingest']> | null = null;
  for (const packet of packets) {
    // Sequence first: within one boot `seq` only grows, so a report at or
    // below the last one is a replay unless the board rebooted. Uptime alone
    // misread a retried batch that spanned the millis() wrap: its pre-wrap
    // reports looked newer than the post-wrap ones already stored.
    const boot = packet.boot ?? null;
    let repeated = lastSeq !== null && packet.seq <= lastSeq;
    let rebooted: boolean;
    let stale = false;
    if (boot !== null || bootId !== null) {
      // A boot id on either side (firmware 0.6.2+, or the change to or from
      // it, which takes a reboot): the id decides, not the counters.
      stale = boot !== null && boot === prevBootId;
      rebooted = !stale && boot !== bootId;
      if (rebooted) { prevBootId = bootId; bootId = boot; repeated = false; }
    } else {
      rebooted = repeated && packet.seq < lastSeq! && plausibleBootSeq(packet.seq, packet.timeMs)
        && ((forceEpoch && packet.seq > behindSeq!) || (packet.timeMs < REBOOT_MAX_UPTIME_MS
          && ((lastTimeMs !== null && packet.timeMs + REPLAY_LAG_MS < lastTimeMs)
            || (expectedUptime !== null && expectedUptime - packet.timeMs > REPLAY_LAG_MS))));
    }
    if (stale) continue; // a late retry from the boot before this one
    const wrapped = !repeated && !rebooted && lastTimeMs !== null && packet.timeMs <= lastTimeMs;
    const behind = repeated && !rebooted;
    if (behind && bootId !== null) continue; // a replay within this boot; no reboot to watch for
    if (wrapped || rebooted) {
      forceEpoch = false;
      // A new clock epoch and a hole in the data.
      offset = null;
      lastSeq = null;
      lastTimeMs = null;
      engine.breakContinuity();
      movingReports = 0;
    } else if (behind) {
      droppedBehind += 1;
      maxBehindSeq = Math.max(maxBehindSeq ?? packet.seq, packet.seq);
      continue; // a retried or replayed post: these reports were already counted
    }
    accepted += 1;
    if (offset === null || observed < offset) offset = observed;
    const step = lastTimeMs === null ? null : packet.timeMs - lastTimeMs;
    if (step === null || step > REPORT_GAP_MS) {
      engine.breakContinuity();
      movingReports = 0;
    }
    lastSeq = packet.seq;
    lastTimeMs = packet.timeMs;
    const at = packet.timeMs + offset;
    if (calibrationAfter !== null) {
      if (at < calibrationAfter) continue;
      engine.startCalibration(at, at - calibrationAfter <= EMPTY_ROOM_START_SLACK_MS);
      calibrationAfter = null;
      calibrated = false;
    }
    if (!engine.getBaseline() && !engine.isCalibrating()) engine.startCalibration(at);
    const current = engine.ingest(packet as CsiPacket, at);
    reading = current;
    const event = (kind: MonitorEventKind) => events.push({ deviceId, at, kind, state: current.state,
      motion: current.motion, confidence: current.confidence });
    if (!calibrated && engine.getBaseline()) { calibrated = true; event('calibrated'); }
    if (current.presence && !present) event('presence_start');
    if (!current.presence && present) event('presence_end');
    present = current.presence;

    const moving = current.state === 'MOTION' || current.state === 'HIGH MOTION';
    if (!moving && !movingReports && step !== null && step <= REPORT_GAP_MS
      && current.calibrationProgress === 1) quietMs += step; // only calibrated, observed stillness
    movingReports = moving ? movingReports + 1 : 0;
    if (moving) { quietMs = 0; lastMotionAt = at; }
    if (inEpisode && quietMs >= EPISODE_QUIET_MS) { inEpisode = false; event('motion_end'); }
    if (movingReports >= CONFIRM_REPORTS && !inEpisode) {
      inEpisode = true;
      event('motion_start');
      if (settings.armed && (lastAlertAt === null || at - lastAlertAt >= ALERT_COOLDOWN_MS)) {
        lastAlertAt = at;
        alert = { id: `wifi-${deviceId}-${at}`, deviceId, at, state: current.state, confidence: current.confidence };
        event('alert');
      }
    }
  }
  if (!reading) {
    // Only reports from behind the board's clock: remember since when, so a
    // board that keeps doing it is recognised as rebooted (SUSTAINED_BEHIND_MS).
    if (row && droppedBehind > 0 && accepted === 0) {
      await database.execute({
        sql: `UPDATE wifi_sensing_monitor SET behind_seq = CASE WHEN behind_since IS NULL THEN ? ELSE behind_seq END,
          behind_since = COALESCE(behind_since, ?) WHERE device_id = ?`,
        args: [maxBehindSeq, receivedAt, deviceId],
      });
    }
    return { ran: false, settings, events: [] };
  }

  const revision = randomUUID();
  const columns = {
    engine_state: JSON.stringify(engine.exportState()), last_seq: lastSeq, last_time_ms: lastTimeMs,
    clock_offset: offset === null ? null : Math.round(offset), sensing_state: reading.state,
    presence: reading.presence ? 1 : 0, motion: reading.motion, confidence: reading.confidence,
    moving_reports: movingReports, in_episode: inEpisode ? 1 : 0, quiet_ms: Math.round(quietMs),
    last_motion_at: lastMotionAt, last_alert_at: lastAlertAt, busy: engine.calibrationLooksBusy() ? 1 : 0,
    refinements: engine.autoRefinements(), updated_at: receivedAt, revision, behind_since: null, behind_seq: null,
    boot_id: bootId, prev_boot_id: prevBootId, calibration_after: calibrationAfter,
  };
  const names = Object.keys(columns);
  const values = Object.values(columns);
  // Optimistic concurrency: the write lands only on the row this run read, so
  // two overlapping posts cannot both build on one old state, and a disarm
  // that raced this run voids the alert. The loser's reports are dropped.
  const write: DatabaseStatement = row
    ? {
      sql: `UPDATE wifi_sensing_monitor SET ${names.map(n => `${n} = ?`).join(', ')},
        alert_pending = CASE WHEN armed = 1 AND ? IS NOT NULL
          AND json_array_length(COALESCE(alert_pending, '[]')) < ${MAX_PENDING_ALERTS}
          THEN json_insert(COALESCE(alert_pending, '[]'), '$[#]', json(?)) ELSE alert_pending END,
        version = version + 1 WHERE device_id = ? AND version = ?`,
      args: [...values, alert && JSON.stringify(alert), alert && JSON.stringify(alert), deviceId, num(row.version) ?? 0],
    }
    : {
      // A first row: monitored by default only while fewer than two boards are,
      // and never for a board unpaired while this post was in flight.
      sql: `INSERT INTO wifi_sensing_monitor (device_id, enabled, armed, version, ${names.join(', ')})
        SELECT ?, CASE WHEN (SELECT COUNT(*) FROM wifi_sensing_monitor WHERE enabled = 1) < ${MAX_DEFAULT_MONITORED} THEN 1 ELSE 0 END,
          0, 1, ${names.map(() => '?').join(', ')}
        WHERE EXISTS (SELECT 1 FROM wifi_sensing_devices WHERE id = ?)
        ON CONFLICT(device_id) DO NOTHING`,
      args: [deviceId, ...values, deviceId],
    };
  const committed = `EXISTS (SELECT 1 FROM wifi_sensing_monitor WHERE device_id = ? AND revision = ?)`;
  const [written] = await database.batch([
    write,
    ...events.map(e => ({
      sql: `INSERT INTO wifi_sensing_events (device_id, at, kind, state, motion, confidence)
        SELECT ?, ?, ?, ?, ?, ? WHERE ${committed}`,
      args: [e.deviceId, e.at, e.kind, e.state, e.motion, e.confidence, deviceId, revision],
    })),
    ...(events.length ? [
      { sql: 'DELETE FROM wifi_sensing_events WHERE at < ?', args: [receivedAt - EVENT_RETENTION_MS] },
      {
        sql: `DELETE FROM wifi_sensing_events WHERE device_id = ? AND id NOT IN (
          SELECT id FROM wifi_sensing_events WHERE device_id = ? ORDER BY at DESC, id DESC LIMIT ${MAX_EVENTS_PER_DEVICE})`,
        args: [deviceId, deviceId],
      },
    ] : []),
  ]);
  if (written.rowsAffected === 0) return { ran: false, settings, events: [] };
  return { ran: true, settings, events, summary: {
    state: reading.state, presence: reading.presence, motion: Math.round(reading.motion * 100) / 100,
    reports: packets.length, calibrated: engine.getBaseline() !== null, busyCalibration: engine.calibrationLooksBusy(),
    refinements: engine.autoRefinements(), thresholds: engine.thresholds() } };
}

function parseAlert(value: unknown): PendingAlert | null {
  if (typeof value !== 'string') return null;
  try {
    const alert = JSON.parse(value) as PendingAlert;
    return typeof alert.id === 'string' && num(alert.at) !== null ? alert : null;
  } catch {
    return null;
  }
}

/** The oldest alert waiting for delivery, if any. Read-only. */
export async function pendingAlert(database: DatabaseAdapter, deviceId: string): Promise<PendingAlert | null> {
  const row = (await database.execute({
    sql: "SELECT json_extract(alert_pending, '$[0]') AS alert FROM wifi_sensing_monitor WHERE device_id = ? AND armed = 1",
    args: [deviceId],
  })).rows[0];
  return parseAlert(row?.alert);
}

/**
 * Takes the oldest pending alert for delivery under a lease, so a second post
 * arriving while Telegram is still answering cannot send it again. A delivery
 * that dies holds the lease only until it expires.
 */
export async function claimPendingAlert(database: DatabaseAdapter, deviceId: string, now = Date.now()) {
  const owner = randomUUID();
  const [claimed, row] = await database.batch([
    {
      sql: `UPDATE wifi_sensing_monitor SET alert_lease_until = ?, alert_lease_owner = ?
        WHERE device_id = ? AND armed = 1 AND json_array_length(COALESCE(alert_pending, '[]')) > 0
          AND (alert_lease_until IS NULL OR alert_lease_until <= ?)`,
      args: [now + ALERT_LEASE_MS, owner, deviceId, now],
    },
    { sql: "SELECT json_extract(alert_pending, '$[0]') AS alert FROM wifi_sensing_monitor WHERE device_id = ?", args: [deviceId] },
  ]);
  const alert = claimed.rowsAffected > 0 ? parseAlert(row.rows[0]?.alert) : null;
  return alert ? { alert, owner } : null;
}

/**
 * Removes a delivered alert from the queue (whoever delivered it), or records
 * why it is still pending. The lease is released only by its owner: a sender
 * that overran its lease must not free the one a later sender now holds.
 */
export async function settleAlert(database: DatabaseAdapter, alert: PendingAlert, error: string | null, owner: string) {
  const release = `alert_lease_until = CASE WHEN alert_lease_owner = ? THEN NULL ELSE alert_lease_until END,
    alert_lease_owner = CASE WHEN alert_lease_owner = ? THEN NULL ELSE alert_lease_owner END`;
  await database.execute(error === null
    ? {
      sql: `UPDATE wifi_sensing_monitor SET ${release}, alert_error = NULL,
        alert_pending = (SELECT json_group_array(json(value)) FROM json_each(COALESCE(wifi_sensing_monitor.alert_pending, '[]'))
          WHERE json_extract(value, '$.id') <> ?)
        WHERE device_id = ?`,
      args: [owner, owner, alert.id, alert.deviceId],
    }
    : {
      sql: `UPDATE wifi_sensing_monitor SET alert_error = ?, ${release} WHERE device_id = ?`,
      args: [error.slice(0, 200), owner, owner, alert.deviceId],
    });
}

function snapshotOf(deviceId: string, row: Row | undefined, lastSeenAt: number | null, now: number): MonitorSnapshot {
  const settings = settingsOf(row?.enabled, row?.armed);
  const updatedAt = num(row?.updated_at);
  // A silent board, or one that only heartbeats: its last conclusion is not current.
  const stale = lastSeenAt === null || now - lastSeenAt > MONITOR_STALE_MS
    || updatedAt === null || now - updatedAt > MONITOR_STALE_MS;
  const state = typeof row?.sensing_state === 'string' ? row.sensing_state as SensingState : null;
  let emptyReferenceAt: number | null = null;
  let sensedAt: number | null = null;
  try {
    const engineState = JSON.parse(String(row?.engine_state));
    emptyReferenceAt = num(engineState?.baseline?.emptyReferenceAt);
    sensedAt = num(engineState?.current?.receivedAt);
  } catch { /* no baseline */ }
  return {
    deviceId, ...settings,
    waitingForQuiet: settings.armed && flag(row?.in_episode),
    state: state === null ? null : stale ? 'SIGNAL LOST' : state,
    presence: !stale && flag(row?.presence),
    motion: stale ? 0 : num(row?.motion) ?? 0,
    confidence: stale ? 0 : num(row?.confidence) ?? 0,
    lastMotionAt: num(row?.last_motion_at), lastAlertAt: num(row?.last_alert_at), updatedAt,
    calibrated: state !== null && state !== 'CALIBRATING' && state !== 'UNCALIBRATED',
    busyCalibration: flag(row?.busy), autoRefinements: num(row?.refinements) ?? 0,
    alertError: typeof row?.alert_error === 'string' ? row.alert_error : null,
    fullRateUntil: num(row?.full_rate_until), calibrationAfter: num(row?.calibration_after), emptyReferenceAt,
    sensedAt,
  };
}

/** Every paired board's monitor state and the latest events, newest first. */
export async function readMonitor(
  database: DatabaseAdapter,
  devices: readonly Readonly<{ id: string; lastSeenAt: number | null }>[],
  now = Date.now(),
) {
  if (devices.length === 0) return { monitors: [] as MonitorSnapshot[], events: [] as MonitorEvent[] };
  const marks = devices.map(() => '?').join(', ');
  const ids = devices.map(d => d.id);
  const [rows, eventRows] = await database.batch([
    { sql: `SELECT * FROM wifi_sensing_monitor WHERE device_id IN (${marks})`, args: ids },
    {
      sql: `SELECT id, device_id, at, kind, state, motion, confidence FROM wifi_sensing_events
        WHERE device_id IN (${marks}) ORDER BY at DESC, id DESC LIMIT ${MAX_EVENTS_PER_READ}`,
      args: ids,
    },
  ]);
  const byId = new Map(rows.rows.map(row => [String(row.device_id), row as Row]));
  return {
    monitors: devices.map(d => snapshotOf(d.id, byId.get(d.id), d.lastSeenAt, now)),
    events: eventRows.rows.map(row => ({
      id: num(row.id) ?? 0, deviceId: String(row.device_id), at: num(row.at) ?? 0,
      kind: String(row.kind) as MonitorEventKind, state: String(row.state) as SensingState,
      motion: num(row.motion) ?? 0, confidence: num(row.confidence) ?? 0,
    })),
  };
}
