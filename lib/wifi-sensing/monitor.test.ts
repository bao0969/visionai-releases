import assert from 'node:assert/strict';
import test from 'node:test';
import { startEmptyRoomCalibration, startRecognitionTrial, RECOGNITION_TRIAL_MS } from './monitor.ts';
import { createDatabaseAdapter, type DatabaseAdapter } from '../db/adapter.ts';
import { createDevice } from './remote-store.ts';
import {
  ALERT_COOLDOWN_MS, ARMED_INTERVAL_MS, EPISODE_QUIET_MS, MAX_DEFAULT_MONITORED, MONITOR_INTERVAL_MS, MONITOR_STALE_MS,
  claimPendingAlert, monitorSettings, pendingAlert, postInterval, readMonitor, runMonitor, settleAlert, updateMonitorSettings,
} from './monitor.ts';
import { deliverPendingWifiAlert, type WifiDeliveryDependencies } from './monitor-delivery.ts';

const memory = () => createDatabaseAdapter({ localFilename: ':memory:', environment: {} });

/** Deterministic noise so a failing threshold is reproducible. */
const noise = (seed: number) => { const x = Math.sin(seed * 12.9898) * 43758.5453; return x - Math.floor(x) - 0.5; };

/** One csi_features line; `moving` raises the firmware's jitter the way a walking person does.
 * `boot` is firmware 0.6.2's per-boot id; older firmware sends none. */
function line(seq: number, timeMs: number, moving = false, boot?: number) {
  const jitter = moving ? 0.3 + 0.1 * noise(seq) : 0.02 + 0.004 * noise(seq);
  const slow = moving ? 0.4 + 0.1 * noise(seq + 7) : 0.03 + 0.006 * noise(seq + 7);
  const amplitude = Array.from({ length: 8 }, (_, i) => Math.round((800 + i * 120) * (1 + 0.02 * noise(seq * 8 + i))));
  return JSON.stringify({ type: 'csi_features', protocolVersion: 1, boot, seq, timeMs, csiPackets: seq * 9, windowPackets: 9,
    dropped: 0, rssi: -55, channel: 10, csiLen: 512, pps: 45, jitter: Number(jitter.toFixed(5)),
    jitterSlow: Number(slow.toFixed(5)), amplitude });
}

/** A board that boots at server time `bootAt` and reports every 200 ms. */
class Board {
  seq = 0;
  readonly db: DatabaseAdapter;
  readonly id: string;
  readonly bootAt: number;
  constructor(db: DatabaseAdapter, id: string, bootAt = 1_000_000) {
    this.db = db;
    this.id = id;
    this.bootAt = bootAt;
  }
  /** Posts `seconds` of reports ending at board uptime `untilMs`, received 1 s later. */
  async post(fromMs: number, untilMs: number, moving = false) {
    const lines = [];
    for (let t = fromMs; t < untilMs; t += 200) lines.push(line(++this.seq, t, moving));
    return runMonitor(this.db, this.id, lines, this.bootAt + untilMs + 1000);
  }
  /** Contiguous posts of 4 s from `fromMs` for `durationMs`. */
  async stream(fromMs: number, durationMs: number, moving = false) {
    for (let t = fromMs; t < fromMs + durationMs; t += 4000) await this.post(t, t + 4000, moving);
    return fromMs + durationMs;
  }
}

async function paired(db: DatabaseAdapter) {
  const { id } = await createDevice(db, 1000);
  return new Board(db, id);
}

const kinds = async (db: DatabaseAdapter, id: string) => (await readMonitor(db, [{ id, lastSeenAt: null }])).events
  .map(e => e.kind).reverse();

test('server empty-room calibration ignores old queued reports, pins a new reference, and never arms', async () => {
  const db = memory();
  try {
    const board = await paired(db);
    const start = board.bootAt + 40_000;
    await board.stream(0, 40_000);
    assert.equal(await startEmptyRoomCalibration(db, board.id, start), 'started');
    await board.stream(40_000, 12_000, true); // operator is still leaving
    let snapshot = (await readMonitor(db, [{ id: board.id, lastSeenAt: start }], start)).monitors[0];
    assert.equal(snapshot.state, 'CALIBRATING');
    assert.equal(snapshot.presence, false);
    await board.stream(52_000, 40_000);
    snapshot = (await readMonitor(db, [{ id: board.id, lastSeenAt: board.bootAt + 92_000 }], board.bootAt + 92_000)).monitors[0];
    assert.ok(snapshot.emptyReferenceAt! >= start + 35_000);
    assert.equal(snapshot.calibrationAfter, null);
    assert.equal(snapshot.armed, false);
    assert.equal(snapshot.state, 'NO PRESENCE');
    assert.equal(await pendingAlert(db, board.id), null);
    const settings = { enabled: true, armed: false };
    assert.equal(postInterval(false, settings, 2000, 15000, snapshot.fullRateUntil, start + 1000), 4000);
    assert.equal(postInterval(false, settings, 2000, 15000, snapshot.fullRateUntil, start + RECOGNITION_TRIAL_MS), 10000);
    await updateMonitorSettings(db, board.id, { armed: true });
    assert.equal(await startEmptyRoomCalibration(db, board.id, start), 'armed');
    assert.equal(await startEmptyRoomCalibration(db, 'esp-000000000000', start), 'missing');
  } finally { db.close(); }
});

test('reports resuming long after the empty-room command calibrate without claiming an empty room', async () => {
  const db = memory();
  try {
    const board = await paired(db);
    const start = board.bootAt + 40_000;
    await board.stream(0, 40_000);
    assert.equal(await startEmptyRoomCalibration(db, board.id, start), 'started');
    // The board was offline; it next reports ten minutes later, when nobody vouched for the room.
    await board.stream(640_000, 40_000);
    const snapshot = (await readMonitor(db, [{ id: board.id, lastSeenAt: board.bootAt + 680_000 }], board.bootAt + 680_000)).monitors[0];
    assert.equal(snapshot.calibrationAfter, null);
    assert.equal(snapshot.emptyReferenceAt, null);
    assert.equal(snapshot.calibrated, true);
  } finally { db.close(); }
});

test('an occupied-office trial increases capture rate without changing the learned background or asserting empty', async () => {
  const db = memory();
  try {
    const board = await paired(db);
    await board.stream(0, 40_000);
    const before = (await db.execute({ sql: 'SELECT engine_state FROM wifi_sensing_monitor WHERE device_id = ?', args: [board.id] })).rows[0].engine_state;
    const now = board.bootAt + 40_000;
    assert.equal(await startRecognitionTrial(db, board.id, now), 'started');
    const row = (await db.execute({ sql: 'SELECT * FROM wifi_sensing_monitor WHERE device_id = ?', args: [board.id] })).rows[0];
    assert.equal(row.engine_state, before);
    assert.equal(row.armed, 0);
    assert.equal(row.calibration_after, null);
    assert.equal(row.full_rate_until, now + RECOGNITION_TRIAL_MS);
    await updateMonitorSettings(db, board.id, { armed: true });
    assert.equal(await startRecognitionTrial(db, board.id, now), 'armed');
    assert.equal(await startRecognitionTrial(db, 'esp-000000000000', now), 'missing');
  } finally { db.close(); }
});

test('a monitored board calibrates itself from its posts and records events without any dashboard', async () => {
  const db = memory();
  const board = await paired(db);
  let t = await board.stream(0, 40_000);
  const snapshot = (await readMonitor(db, [{ id: board.id, lastSeenAt: board.bootAt + t }], board.bootAt + t + 1000)).monitors[0];
  assert.equal(snapshot.calibrated, true);
  assert.equal(snapshot.state, 'NO PRESENCE');
  assert.deepEqual(await kinds(db, board.id), ['calibrated']);
  t = await board.stream(t, 8000, true);
  const events = await kinds(db, board.id);
  assert.ok(events.includes('motion_start'), events.join());
  assert.ok(events.includes('presence_start'), events.join());
  assert.ok(!events.includes('alert'), 'a disarmed board never alerts');
  assert.equal(await pendingAlert(db, board.id), null);
  const live = (await readMonitor(db, [{ id: board.id, lastSeenAt: board.bootAt + t }], board.bootAt + t + 1000)).monitors[0];
  assert.match(live.state ?? '', /MOTION/);
  const later = (await readMonitor(db, [{ id: board.id, lastSeenAt: board.bootAt + t }], board.bootAt + t + MONITOR_STALE_MS + 2000)).monitors[0];
  assert.equal(later.state, 'SIGNAL LOST', 'a silent board is not reported as still moving');
  assert.equal(later.presence, false);
});

test('armed: waits for two quiet minutes, then alerts once per motion episode, and delivery retries until it succeeds', async () => {
  const db = memory();
  const board = await paired(db);
  let t = await board.stream(0, 30_000);
  assert.deepEqual(await updateMonitorSettings(db, board.id, { armed: true }), { enabled: true, armed: true });
  const waiting = (await readMonitor(db, [{ id: board.id, lastSeenAt: board.bootAt + t }], board.bootAt + t)).monitors[0];
  assert.equal(waiting.waitingForQuiet, true);
  // Motion before the room has been quiet for two minutes: no alert.
  t = await board.stream(t, 8000, true);
  assert.equal(await pendingAlert(db, board.id), null);
  t = await board.stream(t, EPISODE_QUIET_MS + 8000);
  assert.equal((await readMonitor(db, [{ id: board.id, lastSeenAt: null }])).monitors[0].waitingForQuiet, false);
  t = await board.stream(t, 8000, true);
  const alert = await pendingAlert(db, board.id);
  assert.ok(alert, 'confirmed motion in a quiet armed room alerts');
  // More motion in the same episode adds nothing.
  t = await board.stream(t, 8000, true);
  assert.equal((await kinds(db, board.id)).filter(k => k === 'alert').length, 1);

  const sent: string[] = [];
  let telegramUp = false;
  const fakes: WifiDeliveryDependencies = {
    insertAlert: async input => { sent.push(`history:${input.id}`); return { ...input, createdAt: '' }; },
    consumeRateLimit: async () => ({ allowed: true }),
    alertNotifier: () => ({
      provider: 'zalo', label: 'Zalo', configured: true,
      send: async payload => {
        if (!telegramUp) return { sent: false, reason: 'network' };
        sent.push(`telegram:${payload.label}`);
        return { sent: true };
      },
    }),
  };
  assert.equal(await deliverPendingWifiAlert(db, board.id, fakes), 'pending');
  const failed = (await readMonitor(db, [{ id: board.id, lastSeenAt: null }])).monitors[0];
  assert.match(failed.alertError ?? '', /thử lại/);
  telegramUp = true;
  assert.equal(await deliverPendingWifiAlert(db, board.id, fakes), 'delivered');
  assert.equal(await deliverPendingWifiAlert(db, board.id, fakes), 'none');
  assert.deepEqual(sent.filter(s => s.startsWith('history:')), [`history:${alert.id}`, `history:${alert.id}`],
    'the history write is retried with the same id, so it stays one row');
  assert.equal(sent.filter(s => s.startsWith('telegram:')).length, 1);
  assert.equal((await readMonitor(db, [{ id: board.id, lastSeenAt: null }])).monitors[0].alertError, null);
  void t;
});

test('disarming drops an undelivered alert; a disabled board is not monitored', async () => {
  const db = memory();
  const board = await paired(db);
  let t = await board.stream(0, 30_000);
  await updateMonitorSettings(db, board.id, { armed: true });
  t = await board.stream(t, EPISODE_QUIET_MS + 8000);
  t = await board.stream(t, 8000, true);
  assert.ok(await pendingAlert(db, board.id));
  await updateMonitorSettings(db, board.id, { armed: false });
  assert.equal(await pendingAlert(db, board.id), null);
  assert.deepEqual(await updateMonitorSettings(db, board.id, { enabled: false }), { enabled: false, armed: false });
  const result = await board.post(t, t + 4000, true);
  assert.equal(result.ran, false);
  assert.equal(await updateMonitorSettings(db, 'esp-000000000000', { armed: true }), null, 'unknown boards cannot be armed');
});

test('a replayed post is not counted twice and a reboot is not mistaken for a replay', async () => {
  const db = memory();
  const board = await paired(db);
  const lines = Array.from({ length: 20 }, (_, i) => line(i + 1, 10_000 + i * 200));
  assert.equal((await runMonitor(db, board.id, lines, 1_020_000)).ran, true);
  const before = (await db.execute({ sql: 'SELECT last_seq, version FROM wifi_sensing_monitor' })).rows[0];
  assert.equal((await runMonitor(db, board.id, lines, 1_021_000)).ran, false, 'the firmware retry of the same lines');
  const after = (await db.execute({ sql: 'SELECT last_seq, version FROM wifi_sensing_monitor' })).rows[0];
  assert.deepEqual(after, before);
  // Uptime back to a few seconds: the board rebooted, and its reports are new.
  const rebooted = Array.from({ length: 10 }, (_, i) => line(i + 1, 3000 + i * 200));
  assert.equal((await runMonitor(db, board.id, rebooted, 1_200_000)).ran, true);
});

test('overlapping posts cannot both build on the same stored state', async () => {
  const db = memory();
  const board = await paired(db);
  await board.post(0, 4000);
  const a = Array.from({ length: 20 }, (_, i) => line(100 + i, 4000 + i * 200));
  const b = Array.from({ length: 20 }, (_, i) => line(200 + i, 8000 + i * 200));
  const results = await Promise.all([runMonitor(db, board.id, a, 1_009_000), runMonitor(db, board.id, b, 1_013_000)]);
  assert.deepEqual(results.map(r => r.ran).sort(), [false, true]);
});

test('posts for an unpaired board create nothing, and only two boards are monitored by default', async () => {
  const db = memory();
  const boards = [await paired(db), await paired(db), await paired(db)];
  await runMonitor(db, 'esp-000000000000', [line(1, 1000)], 5000);
  assert.equal((await db.execute({ sql: 'SELECT COUNT(*) AS n FROM wifi_sensing_monitor' })).rows[0].n, 0);
  for (const board of boards) await board.post(0, 4000);
  const enabled = await Promise.all(boards.map(async board => (await monitorSettings(db, board.id)).enabled));
  assert.deepEqual(enabled, [...Array(MAX_DEFAULT_MONITORED).fill(true), false]);
  assert.deepEqual(await updateMonitorSettings(db, boards[2].id, { enabled: true }), { enabled: true, armed: false },
    'the owner can still choose to monitor more');
});

test('the post interval follows who is listening', () => {
  assert.equal(postInterval(true, { enabled: true, armed: true }, 2000, 15_000), 2000);
  assert.equal(postInterval(false, { enabled: true, armed: true }, 2000, 15_000), ARMED_INTERVAL_MS);
  assert.equal(postInterval(false, { enabled: true, armed: false }, 2000, 15_000), MONITOR_INTERVAL_MS);
  assert.equal(postInterval(false, { enabled: false, armed: false }, 2000, 15_000), 15_000);
});

test('missing data is not quiet: holes between partial posts do not count toward the two quiet minutes', async () => {
  const db = memory();
  const board = await paired(db);
  let t = await board.stream(0, 30_000);
  await updateMonitorSettings(db, board.id, { armed: true });
  // Five seconds reported out of every ten, for 2.5 minutes of wall time.
  for (let end = t + 150_000; t < end; t += 10_000) await board.post(t + 5000, t + 10_000);
  const row = (await db.execute({ sql: 'SELECT quiet_ms, in_episode FROM wifi_sensing_monitor' })).rows[0];
  assert.ok(Number(row.quiet_ms) < EPISODE_QUIET_MS, `quiet ${row.quiet_ms}`);
  assert.equal(row.in_episode, 1);
});

const fakes = (overrides: Partial<WifiDeliveryDependencies> & {
  send?: ReturnType<WifiDeliveryDependencies['alertNotifier']>['send'];
} = {}): WifiDeliveryDependencies => ({
  insertAlert: async input => ({ ...input, createdAt: '' }),
  alertNotifier: () => ({ provider: 'zalo', label: 'Zalo', configured: true, send: overrides.send ?? (async () => ({ sent: true })) }),
  consumeRateLimit: async () => ({ allowed: true }),
  ...overrides,
});

/** An armed board that has been quiet long enough and then sees one motion episode. */
async function armedEpisode(board: Board, from: number) {
  let t = await board.stream(from, EPISODE_QUIET_MS + 8000);
  t = await board.stream(t, 8000, true);
  return t;
}

test('an undelivered alert is not overwritten by the next episode', async () => {
  const db = memory();
  const board = await paired(db);
  let t = await board.stream(0, 30_000);
  await updateMonitorSettings(db, board.id, { armed: true });
  t = await armedEpisode(board, t);
  const first = await pendingAlert(db, board.id);
  assert.ok(first);
  // Telegram stays down past the cooldown; a second episode happens meanwhile.
  t = await board.stream(t, ALERT_COOLDOWN_MS);
  t = await armedEpisode(board, t);
  const queued = String((await db.execute({ sql: 'SELECT alert_pending FROM wifi_sensing_monitor' })).rows[0].alert_pending);
  assert.equal(JSON.parse(queued).length, 2);
  assert.equal((await pendingAlert(db, board.id))?.id, first.id, 'the oldest goes first');
  const sent: string[] = [];
  const deps = fakes({ send: async () => { sent.push('x'); return { sent: true }; } });
  assert.equal(await deliverPendingWifiAlert(db, board.id, deps), 'delivered');
  assert.equal(await deliverPendingWifiAlert(db, board.id, deps), 'delivered');
  assert.equal(await deliverPendingWifiAlert(db, board.id, deps), 'none');
  assert.equal(sent.length, 2);
  void t;
});

test('a delivery in flight holds a lease, so an overlapping post does not send it again', async () => {
  const db = memory();
  const board = await paired(db);
  const t = await board.stream(0, 30_000);
  await updateMonitorSettings(db, board.id, { armed: true });
  await armedEpisode(board, t);
  const first = await claimPendingAlert(db, board.id, 1_000);
  assert.ok(first);
  assert.equal(await claimPendingAlert(db, board.id, 2_000), null, 'held by the first delivery');
  const second = await claimPendingAlert(db, board.id, 1_000 + 31_000);
  assert.ok(second, 'a delivery that overran its lease loses it');
  await settleAlert(db, first.alert, 'Telegram down', first.owner);
  assert.equal(await claimPendingAlert(db, board.id, 33_000), null, 'the late first sender does not free the second one\'s lease');
  await settleAlert(db, second.alert, 'Telegram down', second.owner);
  assert.ok(await claimPendingAlert(db, board.id, 34_000), 'a failed delivery releases its own lease at once');
});

test('a history store that did not keep the row is not a delivered alert', async () => {
  const db = memory();
  const board = await paired(db);
  const t = await board.stream(0, 30_000);
  await updateMonitorSettings(db, board.id, { armed: true });
  await armedEpisode(board, t);
  let telegram = 0;
  const result = await deliverPendingWifiAlert(db, board.id,
    fakes({ insertAlert: async () => null, send: async () => { telegram += 1; return { sent: true }; } }));
  assert.equal(result, 'pending');
  assert.equal(telegram, 0);
  assert.ok(await pendingAlert(db, board.id));
});

test('an old batch replayed later is not mistaken for a reboot of a long-running board', async () => {
  const db = memory();
  const board = await paired(db);
  // Twenty minutes of uptime, then a replay of reports from minute 11.
  await board.stream(660_000, 540_000);
  const replay = Array.from({ length: 20 }, (_, i) => line(100 + i, 700_000 + i * 200, true));
  assert.equal((await runMonitor(db, board.id, replay, 1_000_000 + 1_300_000)).ran, false);
  // A real reboot: seq and uptime both start again.
  const rebooted = Array.from({ length: 20 }, (_, i) => line(i + 1, 12_000 + i * 200));
  assert.equal((await runMonitor(db, board.id, rebooted, 1_000_000 + 1_320_000)).ran, true);
});

test('a board that rebooted and came back after a long outage is taken again once it keeps posting', async () => {
  const db = memory();
  const board = await paired(db);
  await board.stream(3_000_000, 60_000); // an hour of uptime
  // Rebooted, offline, back at 12 minutes of uptime: looks behind its old clock.
  let seq = 0;
  const post = (uptime: number, at: number) => runMonitor(db, board.id,
    Array.from({ length: 20 }, (_, i) => line(++seq, uptime + i * 200)), at);
  const base = 1_000_000 + 3_060_000 + 15 * 60_000;
  assert.equal((await post(720_000, base)).ran, false);
  assert.equal((await post(724_000, base + 30_000)).ran, false);
  assert.equal((await post(728_000, base + 70_000)).ran, true, 'a minute of fresh posts is a live board, not a retry');
  assert.equal((await post(732_000, base + 74_000)).ran, true);
});

test('a batch spanning the uptime wrap keeps its order and lands on the new clock', async () => {
  const db = memory();
  const board = await paired(db);
  const wrapAt = 2 ** 32;
  const before = Array.from({ length: 10 }, (_, i) => line(1000 + i, wrapAt - 4000 + i * 200));
  assert.equal((await runMonitor(db, board.id, before, 5_000_000)).ran, true);
  const spanning = [...Array.from({ length: 5 }, (_, i) => line(1010 + i, wrapAt - 2000 + i * 200)),
    ...Array.from({ length: 5 }, (_, i) => line(1015 + i, i * 200))];
  assert.equal((await runMonitor(db, board.id, spanning, 5_003_000)).ran, true);
  const row = (await db.execute({ sql: 'SELECT last_seq, last_time_ms, updated_at FROM wifi_sensing_monitor' })).rows[0];
  assert.equal(Number(row.last_seq), 1019, 'the saved counters end on the newest report');
  assert.equal(Number(row.last_time_ms), 800);
  // The firmware retries that same batch: none of it is new, before or after the wrap.
  assert.equal((await runMonitor(db, board.id, spanning, 5_003_500)).ran, false);
  const after = (await db.execute({ sql: 'SELECT last_seq, last_time_ms, last_motion_at FROM wifi_sensing_monitor' })).rows[0];
  assert.deepEqual([Number(after.last_seq), Number(after.last_time_ms)], [1019, 800]);
  assert.ok(after.last_motion_at === null || Number(after.last_motion_at) < 5_010_000, 'nothing was dated into the future');
  // And again minutes later, with nothing fresh in between: still a replay.
  assert.equal((await runMonitor(db, board.id, spanning, 5_003_500 + 120_000)).ran, false);
  assert.equal((await runMonitor(db, board.id, spanning, 5_003_500 + 240_000)).ran, false);
});

const counters = async (db: DatabaseAdapter) => {
  const row = (await db.execute({ sql: 'SELECT last_seq, last_time_ms, boot_id, prev_boot_id, version FROM wifi_sensing_monitor' })).rows[0];
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value === null ? null : Number(value)]));
};

test('with boot ids, an early-boot batch replayed minutes later is rejected, where the counters alone take it again', async () => {
  for (const boot of [undefined, 3_000_000_001]) {
    const db = memory();
    const board = await paired(db);
    const batch = (from: number, uptime: number) => Array.from({ length: 20 }, (_, i) => line(from + i, uptime + i * 200, false, boot));
    const early = batch(1, 3000);
    assert.equal((await runMonitor(db, board.id, early, 1_008_000)).ran, true);
    // Five minutes of normal posts from the same boot.
    let seq = 21;
    for (let uptime = 7000; uptime < 300_000; uptime += 4000, seq += 20) {
      await runMonitor(db, board.id, batch(seq, uptime), 1_000_000 + uptime + 5000);
    }
    const before = await counters(db);
    const replayed = await runMonitor(db, board.id, early, 1_000_000 + 600_000);
    if (boot === undefined) {
      // The documented limit of firmware without a boot id: it passes for a reboot.
      assert.equal(replayed.ran, true);
    } else {
      assert.equal(replayed.ran, false, 'same boot id, seq already counted: a replay');
      assert.deepEqual(await counters(db), before, 'nothing about the stored state moved');
      assert.equal(before.boot_id, boot);
    }
  }
});

test('a new boot id is a reboot at once, whatever the uptime, and a late retry of the old boot is dropped', async () => {
  const db = memory();
  const board = await paired(db);
  const [first, second] = [111, 222];
  const batch = (boot: number, from: number, uptime: number) =>
    Array.from({ length: 20 }, (_, i) => line(from + i, uptime + i * 200, false, boot));
  // An hour of uptime on the first boot.
  assert.equal((await runMonitor(db, board.id, batch(first, 18_000, 3_600_000), 5_000_000)).ran, true);
  // Rebooted and offline, back at 12 minutes of uptime: the counters would wait a
  // minute of posts before believing this (SUSTAINED_BEHIND_MS); the id needs none.
  assert.equal((await runMonitor(db, board.id, batch(second, 4000, 720_000), 5_000_000 + 900_000)).ran, true);
  assert.deepEqual([(await counters(db)).boot_id, (await counters(db)).prev_boot_id], [second, first]);
  // A retry from the first boot that arrives late, with a larger seq than anything
  // of the second boot: not newer data, and not a third epoch.
  const before = await counters(db);
  assert.equal((await runMonitor(db, board.id, batch(first, 18_020, 3_604_000), 5_000_000 + 901_000)).ran, false);
  assert.deepEqual(await counters(db), before);
  // The second boot goes on as before.
  assert.equal((await runMonitor(db, board.id, batch(second, 4020, 724_000), 5_000_000 + 905_000)).ran, true);
  assert.equal((await counters(db)).last_seq, 4039);
});

test('a board updated to 0.6.2 starts a new epoch on its first boot id, and millis() wrapping keeps the boot', async () => {
  const db = memory();
  const board = await paired(db);
  // Firmware 0.6.1, no boot id, a long-running board.
  const old = Array.from({ length: 20 }, (_, i) => line(90_000 + i, 2 ** 32 - 30_000 + i * 200));
  assert.equal((await runMonitor(db, board.id, old, 7_000_000)).ran, true);
  // Reflashed: seq starts again with a boot id, and is taken at once.
  const boot = 2 ** 32 - 1;
  const fresh = Array.from({ length: 20 }, (_, i) => line(1 + i, 2 ** 32 - 8000 + i * 200, false, boot));
  assert.equal((await runMonitor(db, board.id, fresh, 7_100_000)).ran, true);
  assert.equal((await counters(db)).boot_id, boot);
  // The same boot across the uptime wrap: seq advances, uptime restarts.
  const wrapped = Array.from({ length: 20 }, (_, i) => line(21 + i, (2 ** 32 - 2000 + i * 200) % 2 ** 32, false, boot));
  assert.equal((await runMonitor(db, board.id, wrapped, 7_104_000)).ran, true);
  assert.deepEqual([(await counters(db)).last_seq, (await counters(db)).last_time_ms], [40, 1800]);
  assert.equal((await runMonitor(db, board.id, wrapped, 7_104_500)).ran, false, 'and its retry is a replay');
});
