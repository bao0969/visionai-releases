import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';

export async function GET(request: NextRequest) {
  const valid = await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  return NextResponse.json(
    valid ? { ok: true } : { ok: false },
    {
      status: valid ? 200 : 401,
      headers: { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' },
    },
  );
}
