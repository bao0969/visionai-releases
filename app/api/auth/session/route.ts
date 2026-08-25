import { NextRequest, NextResponse } from 'next/server';
import {
  createSessionToken,
  readSessionToken,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
} from '@/lib/session';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

/** The dashboard calls this every minute while it is open. Renewing on that
 * heartbeat turns the fixed 30 minute window into a sliding one, which is the
 * difference between a surveillance screen that keeps watching and one that
 * drops the operator at the login page mid-shift. The idle timeout still
 * applies - a closed tab stops renewing - and readSessionToken enforces the
 * absolute ceiling, so this cannot extend a session forever. */
export async function GET(request: NextRequest) {
  const session = await readSessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!session) {
    return NextResponse.json({ ok: false }, { status: 401, headers: noStoreHeaders });
  }

  const response = NextResponse.json({ ok: true }, { headers: noStoreHeaders });
  response.cookies.set(SESSION_COOKIE, await createSessionToken(session.issuedAt), {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  return response;
}
