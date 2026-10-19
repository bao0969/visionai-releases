// Scores the server-side Wi-Fi monitor (lib/wifi-sensing/monitor.ts) end to end
// on recorded CSI, through the same code a board's posts reach in production.
//
//   node --experimental-strip-types scripts/score-wifi-monitor.ts office <room_v5.log> <room_labels.json>
//   node --experimental-strip-types scripts/score-wifi-monitor.ts sessions <dataset_info.json> <reports-dir>
//
// The board is simulated as firmware 0.6.0 behaves, not as ideal blocks: one
// status line a second next to the 5/s csi_features lines, a 40-line
// drop-oldest queue, the oldest 30 lines per post, the post interval the server
// asks for, 0.3-1.5 s network latency, and 5% of posts sent twice (a retry
// after a lost response). Reports come from the recordings (office: firmware
// 0.5 log; public sets: scripts/emulate-csi-reports.py output).
//
// office:   the 45-minute desk recording, monitored and disarmed (10 s posts).
//           A walk to or from the desk counts when the monitor recorded motion
//           inside its window. Also reports how often posts were dropped.
// sessions: per board and room, every empty recording played back to back,
//           armed once calibrated (4 s posts): alerts there are false alarms.
//           Then each motion or still-person recording appended after the
//           empties: did an alert fire, and how long after the person appeared?
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabaseAdapter, type DatabaseAdapter } from '../lib/db/adapter.ts';
import { createDevice } from '../lib/wifi-sensing/remote-store.ts';
import { monitorSettings, postInterval, runMonitor, updateMonitorSettings } from '../lib/wifi-sensing/monitor.ts';
import { parseWifiProtocolLine, type CsiPacket } from '../app/wifi-sensing-protocol.ts';

const QUEUE_DEPTH = 40;
const MAX_LINES = 30;

/** Deterministic pseudo-random numbers so a run is reproducible. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
}

function loadReports(path: string): CsiPacket[] {
  const frames: CsiPacket[] = [];
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const result = parseWifiProtocolLine(line);
    if (result.kind === 'packet' && result.packet.type === 'csi_features') frames.push(result.packet);
  }
  return frames;
}

/** Lays recordings end to end on one board clock, starting at 10 s of uptime. */
function concatenate(recordings: CsiPacket[][]) {
  const out: CsiPacket[] = [];
  const starts: number[] = [];
  let clock = 10_000;
  let seq = 0;
  for (const frames of recordings) {
    starts.push(clock);
    const first = frames[0]?.timeMs ?? 0;
    for (const frame of frames) out.push({ ...frame, seq: ++seq, timeMs: clock + frame.timeMs - first });
    clock = (out.at(-1)?.timeMs ?? clock) + 200;
  }
  return { frames: out, starts };
}

type Simulation = Readonly<{
  frames: CsiPacket[];
  /** Board uptime at which to arm, once the monitor has calibrated; null = never. */
  armAt?: number | null;
  seed?: number;
}>;

/** Plays a board's reports through queue, posts and the server monitor. */
async function simulate({ frames, armAt = null, seed = 1 }: Simulation) {
  const db: DatabaseAdapter = createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
  const { id } = await createDevice(db, 0);
  const rand = random(seed);
  const serverOffset = 1_800_000_000_000;
  const queue: string[] = [];
  let dropped = 0;
  let statusSeq = 1_000_000;
  let nextStatus = frames[0].timeMs;
  let nextPost = frames[0].timeMs + 4000;
  let interval = 10_000;
  let armed = false;
  const motionAt: number[] = [];
  const alerts: number[] = [];
  let posts = 0, duplicatePosts = 0;
  let lastMotion: unknown = null;
  const enqueue = (line: string) => {
    if (queue.length >= QUEUE_DEPTH) { queue.shift(); dropped++; }
    queue.push(line);
  };
  for (const frame of frames) {
    while (nextStatus <= frame.timeMs) {
      enqueue(JSON.stringify({ type: 'status', protocolVersion: 1, seq: ++statusSeq, timeMs: nextStatus, wifi: 'connected',
        rssi: frame.rssi, channel: frame.channel, csiEnabled: true, firmwareVersion: '0.6.0', csiPackets: frame.csiPackets, dropped: 0 }));
      nextStatus += 1000;
    }
    enqueue(JSON.stringify(frame));
    if (frame.timeMs < nextPost) continue;
    const lines = queue.splice(0, MAX_LINES);
    const receivedAt = serverOffset + frame.timeMs + 300 + rand() * 1200;
    await runMonitor(db, id, lines, receivedAt);
    posts++;
    if (rand() < 0.05) { await runMonitor(db, id, lines, receivedAt + 500); duplicatePosts++; }
    const row = (await db.execute({ sql: 'SELECT last_motion_at, sensing_state FROM wifi_sensing_monitor WHERE device_id = ?', args: [id] })).rows[0];
    if (row?.last_motion_at !== lastMotion && row?.last_motion_at != null) motionAt.push(Number(row.last_motion_at) - serverOffset);
    lastMotion = row?.last_motion_at;
    if (!armed && armAt !== null && frame.timeMs >= armAt && row?.sensing_state && row.sensing_state !== 'CALIBRATING') {
      await updateMonitorSettings(db, id, { armed: true });
      armed = true;
    }
    interval = postInterval(false, await monitorSettings(db, id), 2000, 15_000);
    nextPost = frame.timeMs + interval;
  }
  const events = (await db.execute({ sql: "SELECT at, kind FROM wifi_sensing_events WHERE device_id = ? ORDER BY at", args: [id] })).rows;
  for (const event of events) if (event.kind === 'alert') alerts.push(Number(event.at) - serverOffset);
  db.close();
  return { motionAt, alerts, posts, duplicatePosts, droppedLines: dropped,
    events: events.reduce<Record<string, number>>((acc, e) => ({ ...acc, [String(e.kind)]: (acc[String(e.kind)] ?? 0) + 1 }), {}) };
}

async function office(logPath: string, labelPath: string) {
  const raw = loadReports(logPath);
  const { frames, starts } = concatenate([raw]);
  const shift = starts[0] - raw[0].timeMs;
  const walks = (JSON.parse(readFileSync(labelPath, 'utf8')) as { name: string; from: number; to: number; kind: string }[])
    .filter(p => p.name === 'WAVE').map(p => ({ ...p, from: p.from + shift, to: p.to + shift }));
  for (const seed of [1, 2, 3]) {
    const result = await simulate({ frames, seed });
    const found = walks.filter(w => result.motionAt.some(t => t >= w.from && t < w.to)).length;
    console.log(JSON.stringify({ scenario: 'office, monitored, 10 s posts', seed, walksWithMotion: `${found}/${walks.length}`,
      posts: result.posts, duplicatePosts: result.duplicatePosts, droppedLineShare: Number((result.droppedLines / (frames.length * 1.2)).toFixed(2)),
      events: result.events }));
  }
}

type Entry = { filename: string; chip: string; environment: string; device_id: string; dataset_role: string };

async function sessions(cataloguePath: string, reportsDir: string) {
  const catalogue = JSON.parse(readFileSync(cataloguePath, 'utf8')) as { files: Record<string, Entry[]> };
  const groups = new Map<string, { label: string; frames: CsiPacket[]; file: string }[]>();
  for (const [label, entries] of Object.entries(catalogue.files)) {
    for (const entry of entries) {
      if (entry.dataset_role === 'exclude') continue;
      const path = join(reportsDir, entry.filename.replace(/\.npz$/, '.log'));
      if (!existsSync(path)) continue;
      const key = `${entry.device_id}|${entry.environment}`;
      groups.set(key, [...(groups.get(key) ?? []), { label, frames: loadReports(path), file: entry.filename }]);
    }
  }
  let emptyHours = 0, falseAlerts = 0;
  const outcome: Record<string, { n: number; alerted: number; latencies: number[] }> = {};
  for (const [key, members] of groups) {
    const empties = members.filter(m => m.label === 'empty' && m.frames.length > 100);
    if (!empties.length) continue;
    const quiet = concatenate(empties.map(m => m.frames));
    const armAt = quiet.frames[0].timeMs + 30_000;
    const base = await simulate({ frames: quiet.frames, armAt });
    falseAlerts += base.alerts.length;
    emptyHours += (quiet.frames.at(-1)!.timeMs - armAt) / 3_600_000;
    // A person must appear after the armed room has been quiet for 2 minutes.
    const quietEnough = quiet.frames.at(-1)!.timeMs - armAt >= 125_000;
    for (const member of members.filter(m => m.label !== 'empty')) {
      if (!quietEnough) continue;
      const scenario = concatenate([...empties.map(m => m.frames), member.frames]);
      const appearedAt = scenario.starts.at(-1)!;
      const result = await simulate({ frames: scenario.frames, armAt });
      const after = result.alerts.filter(t => t >= appearedAt);
      if (process.env.DEBUG && !after.length) console.error('MISS', member.label, member.file, JSON.stringify({
        motionAfter: result.motionAt.filter(t => t >= appearedAt).length, motionBefore: result.motionAt.filter(t => t < appearedAt && t >= armAt).map(t => Math.round((appearedAt - t) / 1000)),
        alerts: result.alerts.map(t => Math.round((t - appearedAt) / 1000)), events: result.events }));
      const bucket = outcome[member.label] ??= { n: 0, alerted: 0, latencies: [] };
      bucket.n++;
      if (after.length) { bucket.alerted++; bucket.latencies.push(after[0] - appearedAt); }
    }
    console.error(`${key}: ${empties.length} empty recordings, ${base.alerts.length} false alerts`);
  }
  const median = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : null;
  console.log(JSON.stringify({ scenario: 'armed, 4 s posts', emptyHours: Number(emptyHours.toFixed(2)), falseAlerts,
    byLabel: Object.fromEntries(Object.entries(outcome).map(([label, b]) => [label,
      { alerted: `${b.alerted}/${b.n}`, medianLatencyS: median(b.latencies) === null ? null : Number((median(b.latencies)! / 1000).toFixed(1)) }])) }));
}

const [mode, a, b] = process.argv.slice(2);
if (mode === 'office' && a && b) await office(a, b);
else if (mode === 'sessions' && a && b) await sessions(a, b);
else {
  console.error('usage: score-wifi-monitor.ts office <room_v5.log> <room_labels.json> | sessions <dataset_info.json> <reports-dir>');
  process.exit(2);
}
