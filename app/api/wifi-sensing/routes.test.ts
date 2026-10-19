import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../lib/session.ts';
import { closeWifiSensingDatabaseForTests } from '../../../lib/wifi-sensing/remote-store.ts';
import { DELETE, GET as listDevices, POST as pair } from './devices/route.ts';
import { POST as ingest } from './ingest/route.ts';
import { GET as stream } from './stream/route.ts';
import { GET as monitor, PATCH as setMonitor } from './monitor/route.ts';
import { GET as candidates, POST as adopt } from './candidates/route.ts';

const SECRET = 'wifi-sensing-route-test-session-secret';
const status = '{"type":"status","protocolVersion":1,"seq":2,"timeMs":1000,"wifi":"connected","rssi":-55,"channel":10,"csiEnabled":true,"firmwareVersion":"0.6.0","csiPackets":40,"dropped":0,"pps":40}';
const frame = '{"type":"csi_features","protocolVersion":1,"seq":3,"timeMs":1200,"csiPackets":49,"windowPackets":9,"dropped":0,"rssi":-55,"channel":10,"csiLen":512,"pps":45,"jitter":0.02,"jitterSlow":0.03,"amplitude":[1,2,3,4,5,6,7,8]}';

async function withEnvironment(run: (session: string) => Promise<void>) {
  const previous = { secret: process.env.VISIONAI_SESSION_SECRET, db: process.env.VISIONAI_WIFI_SENSING_DB, vercel: process.env.VERCEL, auth: process.env.VISIONAI_AUTH_DB };
  process.env.VISIONAI_SESSION_SECRET = SECRET;
  process.env.VISIONAI_WIFI_SENSING_DB = ':memory:';
  // Refused posts consume a shared write budget; keep its counter out of data/.
  process.env.VISIONAI_AUTH_DB = ':memory:';
  delete process.env.VERCEL;
  closeWifiSensingDatabaseForTests();
  try {
    await run(await createSessionToken());
  } finally {
    closeWifiSensingDatabaseForTests();
    for (const [key, value] of [['VISIONAI_SESSION_SECRET', previous.secret], ['VISIONAI_WIFI_SENSING_DB', previous.db], ['VERCEL', previous.vercel], ['VISIONAI_AUTH_DB', previous.auth]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function browser(path: string, method: string, session?: string, origin = 'http://localhost') {
  const headers = new Headers({ host: 'localhost', origin });
  if (session) headers.set('cookie', `${SESSION_COOKIE}=${session}`);
  return new NextRequest(`http://localhost${path}`, { method, headers });
}

function board(id: string, token: string, lines: string[]) {
  const body = JSON.stringify({ lines });
  return new NextRequest('http://localhost/api/wifi-sensing/ingest', {
    method: 'POST',
    headers: new Headers({
      host: 'localhost', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)),
      'x-device-id': id, authorization: `Bearer ${token}`,
    }),
    body,
  });
}

test('pairing and reading need a session; pairing also needs the same origin', async () => {
  await withEnvironment(async (session) => {
    assert.equal((await pair(browser('/api/wifi-sensing/devices', 'POST'))).status, 401);
    assert.equal((await pair(browser('/api/wifi-sensing/devices', 'POST', session, 'https://attacker.example'))).status, 403);
    assert.equal((await listDevices(browser('/api/wifi-sensing/devices', 'GET'))).status, 401);
    assert.equal((await stream(browser('/api/wifi-sensing/stream?device=esp-000000000000', 'GET'))).status, 401);
    assert.equal((await DELETE(browser('/api/wifi-sensing/devices?id=esp-000000000000', 'DELETE', session, 'https://attacker.example'))).status, 403);
  });
});

test('server empty-room calibration requires a same-origin session and enables full-rate capture without arming', async () => {
  await withEnvironment(async (session) => {
    const { id, token } = await (await pair(browser('/api/wifi-sensing/devices', 'POST', session))).json() as { id: string; token: string };
    const request = (cookie?: string, origin = 'http://localhost', extra = {}) => new NextRequest('http://localhost/api/wifi-sensing/monitor', {
      method: 'PATCH', headers: { origin, host: 'localhost', 'content-type': 'application/json', ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}) },
      body: JSON.stringify({ device: id, calibrateEmpty: true, ...extra }),
    });
    assert.equal((await setMonitor(request())).status, 401);
    assert.equal((await setMonitor(request(session, 'https://attacker.example'))).status, 403);
    assert.equal((await setMonitor(request(session, 'http://localhost', { armed: true }))).status, 400);
    assert.equal((await setMonitor(request(session))).status, 200);
    const result = await ingest(board(id, token, [status, frame]));
    assert.equal(result.status, 202);
    assert.equal((await result.json() as { intervalMs: number }).intervalMs, 4000, 'not armed, no viewer, still requests complete batches');
    const read = await (await monitor(browser('/api/wifi-sensing/monitor', 'GET', session))).json() as { monitors: { armed: boolean; state: string }[] };
    assert.equal(read.monitors[0].armed, false);
    assert.equal(read.monitors[0].state, 'CALIBRATING');
  });
});

test('a paired board posts, the dashboard reads, and a wrong token is refused', async () => {
  await withEnvironment(async (session) => {
    const paired = await pair(browser('/api/wifi-sensing/devices', 'POST', session));
    assert.equal(paired.status, 201);
    const { id, token, ingestUrl } = await paired.json() as { id: string; token: string; ingestUrl: string };
    assert.equal(ingestUrl, 'http://localhost/api/wifi-sensing/ingest');

    assert.equal((await ingest(board(id, `${token.slice(0, -1)}x`, [status]))).status, 401);
    const first = await ingest(board(id, token, [status, frame]));
    assert.equal(first.status, 202);
    // Nobody watches, but the server monitor listens: the board streams every 10 s.
    assert.deepEqual(await first.json(), { result: 'heartbeat', active: true, intervalMs: 10_000 });

    // The dashboard starts watching; the board's next post is stored.
    const watching = await stream(browser(`/api/wifi-sensing/stream?device=${id}&after=0`, 'GET', session));
    assert.equal(watching.status, 200);
    await new Promise(resolve => setTimeout(resolve, 850));
    const second = await ingest(board(id, token, [status, frame, '# diagnostic']));
    assert.deepEqual(await second.json(), { result: 'stored', active: true, intervalMs: 2_000 });

    const read = await (await stream(browser(`/api/wifi-sensing/stream?device=${id}&after=0`, 'GET', session))).json() as {
      batches: { lines: string[] }[]; lastStatus: string | null;
    };
    assert.equal(read.batches.length, 1);
    assert.equal(read.batches[0].lines.length, 2, 'the diagnostic line is not stored');
    assert.ok(read.lastStatus?.includes('"firmwareVersion":"0.6.0"'));

    const devices = await (await listDevices(browser('/api/wifi-sensing/devices', 'GET', session))).json() as { devices: { id: string }[] };
    assert.deepEqual(devices.devices.map(d => d.id), [id]);
    assert.equal((await DELETE(browser(`/api/wifi-sensing/devices?id=${id}`, 'DELETE', session))).status, 200);
    assert.equal((await ingest(board(id, token, [status]))).status, 401);
  });
});

function settings(session: string | undefined, body: unknown, origin = 'http://localhost') {
  const headers = new Headers({ host: 'localhost', origin, 'content-type': 'application/json' });
  if (session) headers.set('cookie', `${SESSION_COOKIE}=${session}`);
  return new NextRequest('http://localhost/api/wifi-sensing/monitor', { method: 'PATCH', headers, body: JSON.stringify(body) });
}

test('the server monitor is read with a session and armed only with a session from the same origin', async () => {
  await withEnvironment(async (session) => {
    const { id, token } = await (await pair(browser('/api/wifi-sensing/devices', 'POST', session))).json() as { id: string; token: string };
    assert.equal((await monitor(browser('/api/wifi-sensing/monitor', 'GET'))).status, 401);
    assert.equal((await setMonitor(settings(undefined, { device: id, armed: true }))).status, 401);
    assert.equal((await setMonitor(settings(session, { device: id, armed: true }, 'https://attacker.example'))).status, 403);
    assert.equal((await setMonitor(settings(session, { device: id }))).status, 400);
    assert.equal((await setMonitor(settings(session, { device: id, armed: 'yes' }))).status, 400);
    assert.equal((await setMonitor(settings(session, { device: 'esp-000000000000', armed: true }))).status, 404);

    const armed = await setMonitor(settings(session, { device: id, armed: true }));
    assert.deepEqual(await armed.json(), { enabled: true, armed: true });
    const post = await ingest(board(id, token, [status, frame]));
    assert.deepEqual(await post.json(), { result: 'heartbeat', active: true, intervalMs: 4_000 });

    await setMonitor(settings(session, { device: id, enabled: false }));
    await new Promise(resolve => setTimeout(resolve, 850));
    const idle = await ingest(board(id, token, [status]));
    assert.deepEqual(await idle.json(), { result: 'heartbeat', active: false, intervalMs: 15_000 });

    const read = await (await monitor(browser('/api/wifi-sensing/monitor', 'GET', session))).json() as {
      monitors: { deviceId: string; enabled: boolean; armed: boolean }[]; events: unknown[];
    };
    assert.deepEqual(read.monitors.map(m => [m.deviceId, m.enabled, m.armed]), [[id, false, false]]);
  });
});

function adoptRequest(session: string | undefined, handle: string, origin = 'http://localhost') {
  const headers = new Headers({ host: 'localhost', origin, 'content-type': 'application/json' });
  if (session) headers.set('cookie', `${SESSION_COOKIE}=${session}`);
  return new NextRequest('http://localhost/api/wifi-sensing/candidates', { method: 'POST', headers, body: JSON.stringify({ handle }) });
}

test('a board the server no longer knows is shown to the owner and taken in with one click', async () => {
  await withEnvironment(async (session) => {
    await pair(browser('/api/wifi-sensing/devices', 'POST', session)); // creates the tables
    const lostId = 'esp-0123456789ab';
    const lostToken = 'C'.repeat(43);
    const refused = await ingest(board(lostId, lostToken, [status, frame]));
    assert.equal(refused.status, 401);
    assert.deepEqual(await refused.json(), { error: 'unauthorized' }, 'the sender learns nothing new');

    assert.equal((await candidates(browser('/api/wifi-sensing/candidates', 'GET'))).status, 401);
    const shown = await (await monitor(browser('/api/wifi-sensing/monitor', 'GET', session))).json() as {
      candidates: { handle: string; deviceId: string; adoptable: boolean; firmwareVersion: string }[];
    };
    assert.equal(shown.candidates.length, 1);
    assert.equal(shown.candidates[0].deviceId, lostId);
    assert.equal(shown.candidates[0].firmwareVersion, '0.6.0');
    const { handle } = shown.candidates[0];

    assert.equal((await adopt(adoptRequest(undefined, handle))).status, 401);
    assert.equal((await adopt(adoptRequest(session, handle, 'https://attacker.example'))).status, 403);
    assert.equal((await adopt(adoptRequest(session, handle))).status, 201);
    assert.equal((await adopt(adoptRequest(session, handle))).status, 409, 'single use');

    await new Promise(resolve => setTimeout(resolve, 850));
    const accepted = await ingest(board(lostId, lostToken, [status, frame]));
    assert.equal(accepted.status, 202, 'the board is recognised again without USB');
  });
});
