import { NextRequest, NextResponse } from 'next/server.js';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';
import { SESSION_COOKIE, verifySessionToken } from '../../../../lib/session.ts';
import { createDevice, deleteDevice, DeviceCapacityError, listDevices, wifiSensingDatabase } from '../../../../lib/wifi-sensing/remote-store.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const unavailable = () => NextResponse.json(
  { error: 'Kho dữ liệu Wi‑Fi sensing tạm thời không sẵn sàng.' },
  { status: 503, headers: noStoreHeaders },
);

async function signedIn(request: NextRequest) {
  return verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
}

/** Paired boards, most recently seen first. */
export async function GET(request: NextRequest) {
  if (!await signedIn(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  try {
    return NextResponse.json({ devices: await listDevices(await wifiSensingDatabase()) }, { headers: noStoreHeaders });
  } catch {
    return unavailable();
  }
}

/**
 * Mints a device token for the board on this operator's USB port. The token is
 * returned exactly once so the dashboard can write it to the board over Web
 * Serial; the server keeps only its hash.
 */
export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, { status: CROSS_ORIGIN_REJECTION.status, headers: CROSS_ORIGIN_REJECTION.headers });
  }
  if (!await signedIn(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  try {
    const device = await createDevice(await wifiSensingDatabase());
    const ingestUrl = new URL('/api/wifi-sensing/ingest', request.nextUrl.origin).toString();
    return NextResponse.json({ ...device, ingestUrl }, { status: 201, headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof DeviceCapacityError) return NextResponse.json({ error: error.message }, { status: 409, headers: noStoreHeaders });
    return unavailable();
  }
}

/** Unpairs a board: its token stops working and its buffered data is removed. */
export async function DELETE(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, { status: CROSS_ORIGIN_REJECTION.status, headers: CROSS_ORIGIN_REJECTION.headers });
  }
  if (!await signedIn(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  const id = request.nextUrl.searchParams.get('id') ?? '';
  try {
    const removed = await deleteDevice(await wifiSensingDatabase(), id);
    return NextResponse.json({ removed }, { status: removed ? 200 : 404, headers: noStoreHeaders });
  } catch {
    return unavailable();
  }
}
