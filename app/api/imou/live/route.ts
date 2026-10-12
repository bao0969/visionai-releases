import { NextRequest, NextResponse } from 'next/server';
import { getImouLiveUrl, ImouCameraUnavailableError, imouOperatorMessage, validateImouMediaUrl } from '@/lib/imou';
import { issueMediaTicket } from '@/lib/media-ticket';
import { redactSecrets } from '@/lib/redact';
import { readSessionToken, SESSION_COOKIE } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {
  'Cache-Control': 'private, no-store, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Vercel-CDN-Cache-Control': 'no-store',
  Pragma: 'no-cache',
  Vary: 'Cookie',
};

export async function GET(request: NextRequest) {
  const session = await readSessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!session) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers });
  }

  try {
    // The upstream Imou URL can contain short-lived capability data. Never put
    // that URL in JSON, HTML, a query string, DevTools, browser history or CDN
    // logs. The browser receives only an encrypted ticket bound to this session.
    // `?quality=sd` comes from a browser that could not decode the HD stream.
    const live = await getImouLiveUrl(request.nextUrl.searchParams.get('quality'));
    const target = validateImouMediaUrl(live.url);
    const ticket = issueMediaTicket(target.href, session.issuedAt);
    return NextResponse.json(
      { hlsUrl: `/api/imou/media?ticket=${encodeURIComponent(ticket)}`, quality: live.quality },
      { headers },
    );
  } catch (reason) {
    // Do not echo vendor/fetch exception text to the browser. Upstream errors
    // can include URLs, identifiers or other operational details. The redacted
    // reason goes to the platform log: this catch used to drop it, so a failed
    // "Bật camera" left no record of why.
    console.error('Imou live URL failed:', redactSecrets(reason instanceof Error ? reason.message : String(reason)));
    const unavailable = reason instanceof ImouCameraUnavailableError;
    return NextResponse.json(
      { error: imouOperatorMessage(reason), ...(unavailable ? { camera: reason.state } : {}) },
      { status: unavailable ? 503 : 502, headers },
    );
  }
}
