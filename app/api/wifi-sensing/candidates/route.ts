import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { NextRequest, NextResponse } from 'next/server.js';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';
import { SESSION_COOKIE, verifySessionToken } from '../../../../lib/session.ts';
import { wifiSensingDatabase } from '../../../../lib/wifi-sensing/remote-store.ts';
import { adoptCandidate, listCandidates } from '../../../../lib/wifi-sensing/candidates.ts';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const unavailable = () => NextResponse.json(
  { error: 'Kho dữ liệu Wi‑Fi sensing tạm thời không sẵn sàng.' },
  { status: 503, headers: noStoreHeaders },
);

async function signedIn(request: NextRequest) {
  return verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
}

/** Boards that post but are refused (lib/wifi-sensing/candidates.ts). Self-declared, unverified. */
export async function GET(request: NextRequest) {
  if (!await signedIn(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  try {
    return NextResponse.json({ candidates: await listCandidates(await wifiSensingDatabase()) }, { headers: noStoreHeaders });
  } catch {
    return unavailable();
  }
}

const OUTCOME: Record<string, { status: number; error?: string }> = {
  adopted: { status: 201 },
  stale: { status: 409, error: 'Board này đã đổi mã hoặc không còn gửi. Tải lại danh sách rồi thử lại.' },
  exists: { status: 409, error: 'Đã có board mang mã này; muốn thay mã ghép nối thì cắm USB và ghép nối lại.' },
  full: { status: 409, error: 'Đã đủ board. Huỷ ghép nối một board trước khi nhận board này.' },
};

/** Scheme and host, not host alone: an http:// page must not adopt on the https:// site. */
function exactSameOrigin(request: NextRequest) {
  const origin = request.headers.get('origin');
  if (!origin || !isSameOriginRequest(request.headers)) return false;
  try {
    return new URL(origin).protocol === request.nextUrl.protocol;
  } catch {
    return false;
  }
}

/** Adopts the refused board the owner was shown: `{ handle }`. */
export async function POST(request: NextRequest) {
  if (!exactSameOrigin(request)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, { status: CROSS_ORIGIN_REJECTION.status, headers: CROSS_ORIGIN_REJECTION.headers });
  }
  if (!await signedIn(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return NextResponse.json({ error: 'Yêu cầu không hợp lệ.' }, { status: 415, headers: noStoreHeaders });
  }
  let body: unknown;
  try { body = await readJsonObject(request, 8 * 1024); } catch (error) { return NextResponse.json({ error: 'Dữ liệu yêu cầu không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }
  const handle = body && typeof body === 'object' ? (body as { handle?: unknown }).handle : undefined;
  if (typeof handle !== 'string') return NextResponse.json({ error: 'Yêu cầu không hợp lệ.' }, { status: 400, headers: noStoreHeaders });
  try {
    const outcome = await adoptCandidate(await wifiSensingDatabase(), handle);
    const answer = OUTCOME[outcome];
    return NextResponse.json(answer.error ? { error: answer.error } : { adopted: true }, { status: answer.status, headers: noStoreHeaders });
  } catch {
    return unavailable();
  }
}
