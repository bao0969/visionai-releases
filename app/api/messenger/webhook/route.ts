import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server.js';
import { readBoundedBody, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { recordIncomingMessage } from '../../../../lib/messenger/store.ts';
import { sendMessengerAlert } from '../../../../lib/notify-messenger.ts';

export const runtime = 'nodejs';

/**
 * Meta's Messenger webhook. Public (Meta has no session), so every POST must
 * carry a valid X-Hub-Signature-256 made with MESSENGER_APP_SECRET; without the
 * secret configured the route refuses everything (fail closed). It only reads
 * who wrote to the Page and what they wrote, for pairing and the 24 h window.
 */
const noStore = { 'Cache-Control': 'no-store, max-age=0' };
const MAX_BODY_BYTES = 256 * 1024;

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Subscription handshake: echo the challenge only for our verify token. */
export async function GET(request: NextRequest) {
  const expected = process.env.MESSENGER_VERIFY_TOKEN;
  const params = request.nextUrl.searchParams;
  const challenge = params.get('hub.challenge') ?? '';
  if (!expected || params.get('hub.mode') !== 'subscribe' || !sameSecret(params.get('hub.verify_token') ?? '', expected)
    || !/^[A-Za-z0-9_-]{1,128}$/.test(challenge)) {
    return new NextResponse('Forbidden', { status: 403, headers: noStore });
  }
  return new NextResponse(challenge, { status: 200, headers: { ...noStore, 'Content-Type': 'text/plain' } });
}

type Messaging = { sender?: { id?: unknown }; timestamp?: unknown; message?: { text?: unknown; is_echo?: unknown } };

export async function POST(request: NextRequest) {
  const secret = process.env.MESSENGER_APP_SECRET;
  if (!secret) return new NextResponse('Not configured', { status: 503, headers: noStore });
  let raw: Uint8Array;
  try { raw = await readBoundedBody(request, MAX_BODY_BYTES); }
  catch (error) { return new NextResponse('Bad request', { status: bodyErrorStatus(error), headers: noStore }); }
  const signature = request.headers.get('x-hub-signature-256') ?? '';
  const expected = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  if (!sameSecret(signature, expected)) return new NextResponse('Forbidden', { status: 403, headers: noStore });

  let body: { object?: unknown; entry?: Array<{ messaging?: Messaging[] }> };
  try { body = JSON.parse(Buffer.from(raw).toString('utf8')); }
  catch { return new NextResponse('Bad request', { status: 400, headers: noStore }); }
  if (body.object !== 'page' || !Array.isArray(body.entry)) return new NextResponse('OK', { status: 200, headers: noStore });

  for (const entry of body.entry.slice(0, 20)) {
    for (const event of (Array.isArray(entry?.messaging) ? entry.messaging : []).slice(0, 50)) {
      const psid = typeof event.sender?.id === 'string' ? event.sender.id : '';
      // The Page's own replies come back as echoes; they are not the owner writing.
      if (!psid || event.message?.is_echo === true) continue;
      const text = typeof event.message?.text === 'string' ? event.message.text.slice(0, 500) : '';
      const outcome = await recordIncomingMessage(psid, text, Number(event.timestamp));
      if (outcome === 'paired') {
        await sendMessengerAlert({
          recipient: psid,
          messagingType: 'RESPONSE',
          text: 'Đã kết nối cảnh báo VisionAI với Messenger. Messenger chỉ cho Page nhắn bạn trong 24 giờ sau tin nhắn '
            + 'cuối của bạn, nên hãy nhắn Page một tin bất kỳ mỗi ngày (ví dụ "ok") để luôn nhận được cảnh báo.',
        });
      }
    }
  }
  // Always 200 for a verified delivery, so Meta does not retry and disable the hook.
  return new NextResponse('OK', { status: 200, headers: noStore });
}
