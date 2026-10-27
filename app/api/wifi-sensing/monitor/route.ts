import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server.js';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';
import { SESSION_COOKIE, verifySessionToken } from '../../../../lib/session.ts';
import { listDevices, wifiSensingDatabase } from '../../../../lib/wifi-sensing/remote-store.ts';
import { readMonitor, startEmptyRoomCalibration, startRecognitionTrial, updateMonitorSettings } from '../../../../lib/wifi-sensing/monitor.ts';
import { listCandidates } from '../../../../lib/wifi-sensing/candidates.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const unavailable = () => NextResponse.json(
  { error: 'Kho dữ liệu Wi‑Fi sensing tạm thời không sẵn sàng.' },
  { status: 503, headers: noStoreHeaders },
);
const DEVICE_ID = /^esp-[0-9a-f]{12}$/;

async function signedIn(request: NextRequest) {
  return verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
}

/** Paired boards, what the server-side monitor concluded for each, and the latest events. */
export async function GET(request: NextRequest) {
  if (!await signedIn(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  try {
    const database = await wifiSensingDatabase();
    const devices = await listDevices(database);
    // The paired boards too, so one poll also tells the dashboard a board came online.
    const summary = devices.map(({ id, lastSeenAt }) => ({ id, lastSeenAt }));
    // Refused boards too: a board posting with credentials the server no longer
    // knows used to be invisible, so its sensing silently never happened.
    return NextResponse.json({ devices: summary, ...await readMonitor(database, devices),
      candidates: await listCandidates(database) }, { headers: noStoreHeaders });
  } catch {
    return unavailable();
  }
}

/** Arms or disarms a board, or turns its monitoring on or off: `{ device, armed?, enabled? }`. */
export async function PATCH(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, { status: CROSS_ORIGIN_REJECTION.status, headers: CROSS_ORIGIN_REJECTION.headers });
  }
  if (!await signedIn(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  let body: unknown;
  try { body = await readJsonObject(request, 8 * 1024); } catch (error) { return NextResponse.json({ error: 'Dữ liệu yêu cầu không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }
  const { device, armed, enabled, calibrateEmpty, trial } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (calibrateEmpty !== undefined || trial !== undefined) {
    if (typeof device !== 'string' || !DEVICE_ID.test(device)
      || !((calibrateEmpty === true && trial === undefined) || (trial === true && calibrateEmpty === undefined))
      || armed !== undefined || enabled !== undefined) {
      return NextResponse.json({ error: 'Yêu cầu hiệu chuẩn không hợp lệ.' }, { status: 400, headers: noStoreHeaders });
    }
    try {
      const database = await wifiSensingDatabase();
      const result = calibrateEmpty === true ? await startEmptyRoomCalibration(database, device) : await startRecognitionTrial(database, device);
      if (result === 'armed') return NextResponse.json({ error: 'Tắt canh gác trước khi ghi thử hoặc hiệu chuẩn.' }, { status: 409, headers: noStoreHeaders });
      if (result === 'missing') return NextResponse.json({ error: 'Không có thiết bị này.' }, { status: 404, headers: noStoreHeaders });
      return NextResponse.json({ result, ...(calibrateEmpty ? { leaveSeconds: 15, calibrationSeconds: 20 } : {}), fullRateSeconds: 600 }, { headers: noStoreHeaders });
    } catch { return unavailable(); }
  }
  const valid = typeof device === 'string' && DEVICE_ID.test(device)
    && (armed === undefined || typeof armed === 'boolean') && (enabled === undefined || typeof enabled === 'boolean')
    && (armed !== undefined || enabled !== undefined);
  if (!valid) return NextResponse.json({ error: 'Yêu cầu không hợp lệ.' }, { status: 400, headers: noStoreHeaders });
  try {
    const settings = await updateMonitorSettings(await wifiSensingDatabase(), device as string,
      { armed: armed as boolean | undefined, enabled: enabled as boolean | undefined });
    if (!settings) return NextResponse.json({ error: 'Không có thiết bị này.' }, { status: 404, headers: noStoreHeaders });
    return NextResponse.json(settings, { headers: noStoreHeaders });
  } catch {
    return unavailable();
  }
}
