import { NextRequest } from 'next/server';
import { playlistHasMedia, validateImouMediaUrl } from '@/lib/imou';
import { redactSecrets } from '@/lib/redact';
import { issueMediaTicket, openMediaTicket } from '@/lib/media-ticket';
import { IMOU_MEDIA_TIMEOUT_MS, isMediaTimeout, safeMediaContentType } from '@/lib/imou-media-policy';
import { readSessionToken, SESSION_COOKIE } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStoreHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Vercel-CDN-Cache-Control': 'no-store',
  Pragma: 'no-cache',
  Vary: 'Cookie',
};

/** One line naming the failure and its cause, for the platform log only. */
function describeFailure(reason: unknown): string {
  if (!(reason instanceof Error)) return String(reason);
  const cause = reason.cause;
  const causeText = cause instanceof Error ? `${cause.name}: ${cause.message}` : cause ? String(cause) : '';
  return causeText ? `${reason.message} (${causeText})` : reason.message;
}

async function fetchImou(url: URL, range: string | null, signal: AbortSignal) {
  let current = url;
  for (let redirect = 0; redirect < 4; redirect += 1) {
    let response: Response;
    try {
      response = await fetch(current, {
        cache: 'no-store',
        redirect: 'manual',
        headers: range ? { Range: range } : undefined,
        signal,
      });
    } catch (reason) {
      // A stalled node used to hold the function open until the platform killed
      // it. No cause is attached: the deadline says everything that matters,
      // and nothing from the request (its signed URL) belongs in the log.
      if (isMediaTimeout(reason)) {
        throw new Error(`Node media Imou không phản hồi sau ${IMOU_MEDIA_TIMEOUT_MS / 1000}s.`);
      }
      // Carry the cause so the handler can log why, without it reaching the
      // browser. Without this the proxy returned 502 and nobody — operator or
      // maintainer — could tell a dead node from an expired URL.
      throw new Error('Không kết nối được node media Imou.', { cause: reason });
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, url: current };
    const location = response.headers.get('location');
    if (!location) return { response, url: current };
    current = validateImouMediaUrl(new URL(location, current).href);
  }
  throw new Error('Luồng Imou chuyển hướng quá nhiều lần.');
}

function proxyUrl(url: URL, sessionIssuedAt: number) {
  const ticket = issueMediaTicket(url.href, sessionIssuedAt);
  return `/api/imou/media?ticket=${encodeURIComponent(ticket)}`;
}

function rewritePlaylist(playlist: string, baseUrl: URL, sessionIssuedAt: number) {
  return playlist.split(/\r?\n/).map((line) => {
    const value = line.trim();
    if (!value) return line;
    if (!value.startsWith('#')) {
      return proxyUrl(validateImouMediaUrl(new URL(value, baseUrl).href), sessionIssuedAt);
    }
    return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => (
      `URI="${proxyUrl(validateImouMediaUrl(new URL(uri, baseUrl).href), sessionIssuedAt)}"`
    ));
  }).join('\n');
}

export async function GET(request: NextRequest) {
  const session = await readSessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!session) {
    return Response.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }

  try {
    const ticket = request.nextUrl.searchParams.get('ticket');
    if (!ticket) {
      return Response.json({ error: 'Thiếu media ticket.' }, { status: 400, headers: noStoreHeaders });
    }

    // The raw upstream URL only exists inside authenticated ciphertext and in
    // server memory. It never appears in the browser-facing request URL.
    const upstreamUrl = openMediaTicket(ticket, session.issuedAt);
    // One deadline across redirects and the body: a node that sends headers and
    // then stalls mid-body is as stuck as one that never answers.
    const { response, url } = await fetchImou(
      validateImouMediaUrl(upstreamUrl),
      request.headers.get('range'),
      AbortSignal.timeout(IMOU_MEDIA_TIMEOUT_MS),
    );

    if (!response.ok) {
      // The player only needs the status. An upstream error body is an Imou
      // error page at best, and an unrewritten playlist with raw signed URLs at
      // worst; neither is forwarded.
      await response.body?.cancel().catch(() => undefined);
      return new Response(null, { status: response.status, headers: noStoreHeaders });
    }

    const contentType = response.headers.get('content-type') || '';
    const isPlaylist = /mpegurl/i.test(contentType) || url.pathname.toLowerCase().endsWith('.m3u8');

    if (isPlaylist) {
      const text = await response.text();
      if (!playlistHasMedia(text)) {
        // A camera that stopped sending still gets a valid, empty playlist from
        // the relay; this line is how the log tells that apart from a dead node.
        console.warn('Imou playlist has no segments: the camera is not sending video.');
      }
      const playlist = rewritePlaylist(text, url, session.issuedAt);
      return new Response(playlist, {
        status: response.status,
        headers: {
          ...noStoreHeaders,
          'Content-Type': 'application/vnd.apple.mpegurl',
        },
      });
    }

    const headers = new Headers(noStoreHeaders);
    // Never the upstream type verbatim: HTML or SVG served from this origin
    // would be a live document here (lib/imou-media-policy.ts).
    headers.set('Content-Type', safeMediaContentType(contentType));
    for (const name of ['content-length', 'content-range', 'accept-ranges']) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers });
  } catch (reason) {
    // Keep URL/vendor diagnostics on the server side. Browser responses must not
    // become a side channel for signed stream URLs or account metadata — but
    // "server side" has to mean somewhere readable, and this used to mean
    // nowhere: an empty catch turned every distinct failure into one 502 with
    // no record. A proxied media URL was measured returning 200 and then 502
    // four and a half minutes later, and neither the response nor the log said
    // whether the ticket, the signed upstream URL or the node was the reason.
    //
    // The message is redacted and the upstream URL is never logged; what goes
    // to the platform log is the reason, not the capability.
    console.error('Imou media proxy failed:', redactSecrets(describeFailure(reason)));
    return Response.json(
      { error: 'Không tải được media Imou.' },
      { status: 502, headers: noStoreHeaders },
    );
  }
}
