import { NextRequest, NextResponse } from 'next/server.js';
import { SESSION_COOKIE, verifySessionToken } from '../../../../lib/session.ts';
import { readBatches, wifiSensingDatabase } from '../../../../lib/wifi-sensing/remote-store.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

/** Batches a paired board posted after `after`, for the signed-in dashboard. */
export async function GET(request: NextRequest) {
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }
  const device = request.nextUrl.searchParams.get('device') ?? '';
  const after = Number(request.nextUrl.searchParams.get('after') ?? '0');
  try {
    const result = await readBatches(await wifiSensingDatabase(), device, after);
    if (!result) return NextResponse.json({ error: 'Không có thiết bị này.' }, { status: 404, headers: noStoreHeaders });
    return NextResponse.json(result, { headers: noStoreHeaders });
  } catch {
    return NextResponse.json({ error: 'Kho dữ liệu Wi‑Fi sensing tạm thời không sẵn sàng.' }, { status: 503, headers: noStoreHeaders });
  }
}
