import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { after, NextRequest, NextResponse } from 'next/server.js';
import { trustedClientAddress } from '../../../trusted-client-address.ts';
import {
  ACTIVE_INTERVAL_MS,
  authenticateDeviceForIngest,
  type DeviceIngestState,
  IDLE_INTERVAL_MS,
  ingestBatch,
  MAX_INGEST_BYTES,
  parseIngestBody,
  wifiSensingDatabase,
} from '../../../../lib/wifi-sensing/remote-store.ts';
import { postInterval, runMonitor, settingsOf } from '../../../../lib/wifi-sensing/monitor.ts';
import { deliverPendingWifiAlert } from '../../../../lib/wifi-sensing/monitor-delivery.ts';
import { CANDIDATE_WRITE_INTERVAL_MS, claimedFirmware, recordRefusedPost } from '../../../../lib/wifi-sensing/candidates.ts';
import { consumeSharedRateLimit } from '../../../../lib/http/shared-rate-limit-store.ts';

export const runtime = 'nodejs';

/**
 * Machine-to-machine endpoint for paired ESP32-C6 boards. It is outside the
 * session proxy (a board has no browser session) and authenticates every
 * request with the device id and token minted at pairing. The response tells
 * the board how often to post: every 2 s while a dashboard watches, 4 s while
 * armed, 10 s while only the server monitor listens, else a 15 s heartbeat.
 * Every post with CSI reports also runs the server-side monitor
 * (lib/wifi-sensing/monitor.ts), so detection does not need an open dashboard.
 */
const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const FAILURE_WINDOW_MS = 60_000;
const MAX_FAILURES_PER_WINDOW = 20;
const failures = new Map<string, number[]>();

function tooManyFailures(address: string, now: number) {
  const previous = failures.get(address);
  if (!previous) return false;
  const recent = previous.filter(at => now - at < FAILURE_WINDOW_MS);
  // An address with nothing left in the window holds no entry: every board's
  // successful post used to leave one behind, and only a failure ever trimmed the map.
  if (recent.length) failures.set(address, recent);
  else failures.delete(address);
  return recent.length >= MAX_FAILURES_PER_WINDOW;
}

/** Refused boards written as candidates by this instance, so a board retrying
 * every few seconds costs no database work between the minute-long writes. */
const recentlyRecorded = new Map<string, number>();
/** Candidate writes allowed per minute across every instance. */
const CANDIDATE_WRITE_BUDGET = 30;

/** Remembers a refused post for the owner to see (lib/wifi-sensing/candidates.ts).
 * Best effort and invisible to the sender: the answer is the same 401. */
/** Last monitor summary this instance logged, so the log carries one a minute. */
let lastSummaryLogAt = 0;

/**
 * The server monitor's conclusions in the platform log: every event (rare:
 * calibration, presence and motion episodes, alerts) and a state summary once
 * a minute. This is how the deployment can be checked without a dashboard
 * session. No device id, token or CSI values; the request log already ties
 * the line to the ingest route.
 */
function logMonitor(outcome: Awaited<ReturnType<typeof runMonitor>>, now: number) {
  for (const event of outcome.events) {
    console.info('[wifi-sensing] monitor event', { kind: event.kind, state: event.state,
      motion: Math.round(event.motion * 100) / 100, at: new Date(event.at).toISOString() });
  }
  if (!outcome.summary || now - lastSummaryLogAt < 60_000) return;
  lastSummaryLogAt = now;
  console.info('[wifi-sensing] monitor state', { ...outcome.summary, armed: outcome.settings.armed });
}

/** Last time this instance logged each refusal outcome: at most one line a minute each. */
const loggedOutcomes = new Map<string, number>();

/**
 * Says in the platform log why a refused post was or was not kept as a
 * candidate, so a board that the dashboard never lists can be diagnosed from
 * the request log alone. Shapes and fixed reasons only: never the id, the
 * token or a line.
 */
function logRefusal(outcome: string, now: number, detail: Record<string, unknown>) {
  const last = loggedOutcomes.get(outcome);
  if (last !== undefined && now - last < 60_000) return;
  loggedOutcomes.set(outcome, now);
  console.warn('[wifi-sensing] refused board post', { outcome, ...detail });
}

async function rememberRefusedPost(request: NextRequest, database: Awaited<ReturnType<typeof wifiSensingDatabase>>,
  deviceId: string, token: string, now: number) {
  const shape = {
    deviceIdShape: /^esp-[0-9a-f]{12}$/.test(deviceId) ? 'esp-<12 hex>' : `length ${deviceId.length}`,
    tokenShape: /^[A-Za-z0-9_-]{43}$/.test(token) ? '43 base64url' : `length ${token.length}`,
  };
  try {
    const last = recentlyRecorded.get(deviceId);
    if (last !== undefined && now - last < CANDIDATE_WRITE_INTERVAL_MS) return;
    recentlyRecorded.set(deviceId, now);
    if (recentlyRecorded.size > 200) recentlyRecorded.delete(recentlyRecorded.keys().next().value as string);
    const body: unknown = await readJsonObject(request, MAX_INGEST_BYTES).catch(() => null);
    const claimed = claimedFirmware(body);
    const detail = { ...shape, lines: claimed.lines, firstProblem: claimed.firstProblem, firmware: claimed.firmwareVersion };
    // The shared counter only: its per-process fallback would give every
    // instance its own budget.
    const budget = await consumeSharedRateLimit('wifi-sensing-candidates', CANDIDATE_WRITE_BUDGET, 60_000, now);
    if (!budget.allowed || budget.scope !== 'shared') {
      logRefusal(budget.allowed ? 'budget-not-shared' : 'budget-exhausted', now, detail);
      return;
    }
    logRefusal(await recordRefusedPost(database, deviceId, token, body, now), now, detail);
  } catch (error) {
    logRefusal('error', now, { ...shape, error: error instanceof Error ? error.name : 'unknown' });
  }
}

function recordFailure(address: string, now: number) {
  const recent = failures.get(address) ?? [];
  recent.push(now);
  failures.set(address, recent);
  // Bounded per instance: an address flood cannot grow the map without limit.
  if (failures.size > 1000) failures.delete(failures.keys().next().value as string);
}

export async function POST(request: NextRequest) {
  const now = Date.now();
  const client = trustedClientAddress(request.headers);
  const address = client.trusted ? client.address : 'untrusted';
  if (tooManyFailures(address, now)) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429, headers: { ...noStoreHeaders, 'Retry-After': '60' } });
  }
  const deviceId = request.headers.get('x-device-id') ?? '';
  const token = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return NextResponse.json({ error: 'json_required' }, { status: 415, headers: noStoreHeaders });
  }
  const contentLength = Number(request.headers.get('content-length'));
  if (!Number.isSafeInteger(contentLength) || contentLength <= 0 || contentLength > MAX_INGEST_BYTES) {
    return NextResponse.json({ error: 'body_size' }, { status: 413, headers: noStoreHeaders });
  }
  let database;
  let device: DeviceIngestState | null;
  try {
    database = await wifiSensingDatabase();
    device = await authenticateDeviceForIngest(database, deviceId, token, now);
    if (!device) {
      recordFailure(address, now);
      await rememberRefusedPost(request, database, deviceId, token, now);
      return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: noStoreHeaders });
    }
  } catch {
    return NextResponse.json({ error: 'temporarily_unavailable' }, { status: 503, headers: noStoreHeaders });
  }
  let body: unknown;
  try { body = await readJsonObject(request, MAX_INGEST_BYTES); }
  catch (error) { return NextResponse.json({ error: 'invalid_json' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }
  const parsed = parseIngestBody(body);
  if (!parsed.ok) return NextResponse.json({ error: 'invalid_body' }, { status: 400, headers: noStoreHeaders });
  let outcome;
  try {
    outcome = await ingestBatch(database, deviceId, parsed, now, device);
  } catch {
    return NextResponse.json({ error: 'temporarily_unavailable' }, { status: 503, headers: noStoreHeaders });
  }
  let settings = settingsOf(device.monitorEnabled, device.monitorArmed);
  if (outcome.result !== 'rate_limited') {
    try {
      const monitored = await runMonitor(database, deviceId, parsed.lines, now);
      settings = monitored.settings;
      logMonitor(monitored, now);
    } catch (error) {
      // The batch is already stored for any viewer; a monitor failure must not
      // make the board retry it.
      console.error('[wifi-sensing] monitor failed', { error: error instanceof Error ? error.name : 'unknown' });
    }
    await deliverAfterResponse(() => deliverPendingWifiAlert(database, deviceId));
  }
  // The board streams full batches whenever anyone listens: a viewer or the monitor.
  const active = outcome.active || settings.enabled;
  const intervalMs = postInterval(outcome.active, settings, ACTIVE_INTERVAL_MS, IDLE_INTERVAL_MS, device.fullRateUntil, now);
  return NextResponse.json(
    { result: outcome.result, active, intervalMs },
    { status: outcome.result === 'rate_limited' ? 429 : 202, headers: noStoreHeaders },
  );
}

/** Telegram can take seconds and the board gives up after 8; deliver after
 * answering. Outside a request scope (unit tests) it runs inline. */
async function deliverAfterResponse(task: () => Promise<unknown>) {
  const run = () => task().catch(() => undefined);
  try {
    after(run);
  } catch {
    await run();
  }
}
