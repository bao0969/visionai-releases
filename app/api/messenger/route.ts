import { NextRequest, NextResponse } from 'next/server.js';
import { readJsonObject, bodyErrorStatus } from '../../../lib/http/request-body.ts';
import { verifySessionToken, SESSION_COOKIE } from '../../../lib/session.ts';
import { respondWithStore } from '../../../lib/db/store-response.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../lib/http/same-origin.ts';
import { MESSAGING_WINDOW_MS, readMessengerLink, startPairing, unpairMessenger } from '../../../lib/messenger/store.ts';
import { messengerTokenConfigured, sendMessengerAlert } from '../../../lib/notify-messenger.ts';
import { consumeSharedRateLimit } from '../../../lib/http/shared-rate-limit-store.ts';

export const runtime = 'nodejs';
const noStore = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

async function authorized(request: NextRequest) {
  return verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
}

function crossOrigin() {
  return NextResponse.json(CROSS_ORIGIN_REJECTION.body, { status: CROSS_ORIGIN_REJECTION.status, headers: CROSS_ORIGIN_REJECTION.headers });
}

/** Messenger setup state for the dashboard. The PSID itself is not returned. */
export async function GET(request: NextRequest) {
  if (!await authorized(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStore });
  return respondWithStore('messenger', noStore, async () => {
    const link = await readMessengerLink();
    const envRecipient = Boolean(process.env.MESSENGER_RECIPIENT_ID?.trim());
    const windowEndsAt = link.lastMessageAt ? new Date(Date.parse(link.lastMessageAt) + MESSAGING_WINDOW_MS).toISOString() : null;
    return NextResponse.json({
      token: messengerTokenConfigured(),
      webhook: Boolean(process.env.MESSENGER_APP_SECRET && process.env.MESSENGER_VERIFY_TOKEN),
      paired: Boolean(link.recipientPsid) || envRecipient,
      recipientFrom: envRecipient ? 'env' : link.recipientPsid ? 'pairing' : null,
      pairedAt: link.pairedAt,
      lastMessageAt: link.lastMessageAt,
      windowEndsAt,
      pairingExpiresAt: link.pairingExpiresAt,
    }, { headers: noStore });
  });
}

/** { action: 'pair' } shows a new one-time code; { action: 'test' } sends a test message. */
export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) return crossOrigin();
  if (!await authorized(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStore });
  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, 1024); }
  catch (error) { return NextResponse.json({ error: 'Yêu cầu không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStore }); }
  if (body.action === 'pair') {
    return respondWithStore('messenger', noStore, async () => NextResponse.json(await startPairing(), { headers: noStore }));
  }
  if (body.action === 'test') {
    if (!(await consumeSharedRateLimit('messenger-test', 5, 60_000)).allowed) {
      return NextResponse.json({ sent: false, error: 'Thử lại sau một phút.' }, { status: 429, headers: noStore });
    }
    const time = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium' }).format(new Date());
    const result = await sendMessengerAlert({ text: `✅ Tin thử từ VisionAI\nThời gian: ${time}\nCảnh báo sẽ đến đây kèm tên người, camera và thời gian.` });
    return NextResponse.json({ sent: result.sent, reason: result.reason, error: result.sent ? undefined : result.detail },
      { status: result.sent ? 200 : 424, headers: noStore });
  }
  return NextResponse.json({ error: 'Hành động không hợp lệ.' }, { status: 400, headers: noStore });
}

export async function DELETE(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) return crossOrigin();
  if (!await authorized(request)) return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStore });
  return respondWithStore('messenger', noStore, async () => {
    await unpairMessenger();
    return NextResponse.json({ unpaired: true }, { headers: noStore });
  });
}
