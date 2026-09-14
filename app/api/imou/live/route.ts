import { NextRequest, NextResponse } from 'next/server';
import { getImouLiveUrl, validateImouMediaUrl } from '@/lib/imou';
import { issueMediaTicket } from '@/lib/media-ticket';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';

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
  const sessionToken = request.cookies.get(SESSION_COOKIE)?.value;
  if (!sessionToken || !await verifySessionToken(sessionToken)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers });
  }

  try {
    // The upstream Imou URL can contain short-lived capability data. Never put
    // that URL in JSON, HTML, a query string, DevTools, browser history or CDN
    // logs. The browser receives only an encrypted ticket bound to this session.
    const target = validateImouMediaUrl(await getImouLiveUrl());
    const ticket = issueMediaTicket(target.href, sessionToken);
    return NextResponse.json(
      { hlsUrl: `/api/imou/media?ticket=${encodeURIComponent(ticket)}` },
      { headers },
    );
  } catch {
    // Do not echo vendor/fetch exception text to the browser. Upstream errors
    // can include URLs, identifiers or other operational details.
    return NextResponse.json(
      { error: 'Không thể kết nối Imou Cloud. Kiểm tra cấu hình camera trên máy chủ.' },
      { status: 502, headers },
    );
  }
}
