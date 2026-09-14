import { NextRequest } from 'next/server';
import { validateImouMediaUrl } from '@/lib/imou';
import { issueMediaTicket, openMediaTicket } from '@/lib/media-ticket';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStoreHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Vercel-CDN-Cache-Control': 'no-store',
  Pragma: 'no-cache',
  Vary: 'Cookie',
};

async function fetchImou(url: URL, range: string | null) {
  let current = url;
  for (let redirect = 0; redirect < 4; redirect += 1) {
    let response: Response;
    try {
      response = await fetch(current, {
        cache: 'no-store',
        redirect: 'manual',
        headers: range ? { Range: range } : undefined,
      });
    } catch {
      throw new Error('Không kết nối được node media Imou.');
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, url: current };
    const location = response.headers.get('location');
    if (!location) return { response, url: current };
    current = validateImouMediaUrl(new URL(location, current).href);
  }
  throw new Error('Luồng Imou chuyển hướng quá nhiều lần.');
}

function proxyUrl(url: URL, sessionToken: string) {
  const ticket = issueMediaTicket(url.href, sessionToken);
  return `/api/imou/media?ticket=${encodeURIComponent(ticket)}`;
}

function rewritePlaylist(playlist: string, baseUrl: URL, sessionToken: string) {
  return playlist.split(/\r?\n/).map((line) => {
    const value = line.trim();
    if (!value) return line;
    if (!value.startsWith('#')) {
      return proxyUrl(validateImouMediaUrl(new URL(value, baseUrl).href), sessionToken);
    }
    return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => (
      `URI="${proxyUrl(validateImouMediaUrl(new URL(uri, baseUrl).href), sessionToken)}"`
    ));
  }).join('\n');
}

export async function GET(request: NextRequest) {
  const sessionToken = request.cookies.get(SESSION_COOKIE)?.value;
  if (!sessionToken || !await verifySessionToken(sessionToken)) {
    return Response.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }

  try {
    const ticket = request.nextUrl.searchParams.get('ticket');
    if (!ticket) {
      return Response.json({ error: 'Thiếu media ticket.' }, { status: 400, headers: noStoreHeaders });
    }

    // The raw upstream URL only exists inside authenticated ciphertext and in
    // server memory. It never appears in the browser-facing request URL.
    const upstreamUrl = openMediaTicket(ticket, sessionToken);
    const { response, url } = await fetchImou(
      validateImouMediaUrl(upstreamUrl),
      request.headers.get('range'),
    );
    const contentType = response.headers.get('content-type') || '';
    const isPlaylist = /mpegurl/i.test(contentType) || url.pathname.toLowerCase().endsWith('.m3u8');

    if (isPlaylist && response.ok) {
      const playlist = rewritePlaylist(await response.text(), url, sessionToken);
      return new Response(playlist, {
        status: response.status,
        headers: {
          ...noStoreHeaders,
          'Content-Type': 'application/vnd.apple.mpegurl',
        },
      });
    }

    const headers = new Headers(noStoreHeaders);
    headers.set('Content-Type', contentType || 'application/octet-stream');
    for (const name of ['content-length', 'content-range', 'accept-ranges']) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers });
  } catch {
    // Keep URL/vendor diagnostics on the server side. Browser responses must not
    // become a side channel for signed stream URLs or account metadata.
    return Response.json(
      { error: 'Không tải được media Imou.' },
      { status: 502, headers: noStoreHeaders },
    );
  }
}
