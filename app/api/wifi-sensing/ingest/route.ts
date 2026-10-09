import { NextRequest, NextResponse } from 'next/server.js';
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

export const runtime = 'nodejs';

/**
 * Machine-to-machine endpoint for paired ESP32-C6 boards. It is outside the
 * session proxy (a board has no browser session) and authenticates every
 * request with the device id and token minted at pairing. The response tells
 * the board how often to post: every 2 s while a dashboard watches, else 30 s.
 */
const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const FAILURE_WINDOW_MS = 60_000;
const MAX_FAILURES_PER_WINDOW = 20;
const failures = new Map<string, number[]>();

function tooManyFailures(address: string, now: number) {
  const recent = (failures.get(address) ?? []).filter(at => now - at < FAILURE_WINDOW_MS);
  failures.set(address, recent);
  return recent.length >= MAX_FAILURES_PER_WINDOW;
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
    device = await authenticateDeviceForIngest(database, deviceId, token);
    if (!device) {
      recordFailure(address, now);
      return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: noStoreHeaders });
    }
  } catch {
    return NextResponse.json({ error: 'temporarily_unavailable' }, { status: 503, headers: noStoreHeaders });
  }
  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: 'invalid_json' }, { status: 400, headers: noStoreHeaders }); }
  const parsed = parseIngestBody(body);
  if (!parsed.ok) return NextResponse.json({ error: 'invalid_body' }, { status: 400, headers: noStoreHeaders });
  try {
    const outcome = await ingestBatch(database, deviceId, parsed, now, device);
    const intervalMs = outcome.active ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS;
    return NextResponse.json(
      { result: outcome.result, active: outcome.active, intervalMs },
      { status: outcome.result === 'rate_limited' ? 429 : 202, headers: noStoreHeaders },
    );
  } catch {
    return NextResponse.json({ error: 'temporarily_unavailable' }, { status: 503, headers: noStoreHeaders });
  }
}
