import { NextRequest } from 'next/server';
import { validateImouMediaUrl } from '@/lib/imou';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStoreHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Vercel-CDN-Cache-Control': 'no-store',
  Pragma: 'no-cache',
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
    } catch (error) {
      // A rejected fetch means the node never answered. Say so plainly rather
      // than letting the browser report it as an indistinguishable 502.
      const cause = error instanceof Error ? error.message : 'lỗi mạng';
      throw new Error(`Không kết nối được node media Imou ${current.host} (${cause}).`);
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, url: current };
    const location = response.headers.get('location');
    if (!location) return { response, url: current };
    current = validateImouMediaUrl(new URL(location, current).href);
  }
  throw new Error('Luồng Imou chuyển hướng quá nhiều lần.');
}

function proxyUrl(url: URL) {
  return `/api/imou/media?url=${encodeURIComponent(url.href)}`;
}

function rewritePlaylist(playlist: string, baseUrl: URL) {
  return playlist.split(/\r?\n/).map((line) => {
    const value = line.trim();
    if (!value) return line;
    if (!value.startsWith('#')) return proxyUrl(validateImouMediaUrl(new URL(value, baseUrl).href));
    return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => (
      `URI="${proxyUrl(validateImouMediaUrl(new URL(uri, baseUrl).href))}"`
    ));
  }).join('\n');
}

export async function GET(request: NextRequest) {
  try {
    const rawUrl = request.nextUrl.searchParams.get('url');
    if (!rawUrl) return Response.json({ error: 'Thiếu URL media Imou.' }, { status: 400, headers: noStoreHeaders });

    const { response, url } = await fetchImou(validateImouMediaUrl(rawUrl), request.headers.get('range'));
    const contentType = response.headers.get('content-type') || '';
    const isPlaylist = /mpegurl/i.test(contentType) || url.pathname.toLowerCase().endsWith('.m3u8');

    if (isPlaylist && response.ok) {
      const playlist = rewritePlaylist(await response.text(), url);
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
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Không tải được media Imou.';
    return Response.json({ error: message }, { status: 502, headers: noStoreHeaders });
  }
}
