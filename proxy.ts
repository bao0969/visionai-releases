import { NextRequest, NextResponse } from 'next/server.js';
import { SESSION_COOKIE, verifySessionToken } from './lib/session.ts';

function protectSessionResponse(response: NextResponse, allowPrivateRevalidation = false) {
  // Authentication runs before otherwise-static pages/models. Never let an edge,
  // downstream proxy or browser reuse one session's authorization decision for
  // another request. Vercel-CDN-Cache-Control has priority at Vercel's edge;
  // CDN-Cache-Control covers any additional intermediary in front of the app.
  response.headers.set(
    'Cache-Control',
    allowPrivateRevalidation
      ? 'private, max-age=0, must-revalidate'
      : 'private, no-store, max-age=0',
  );
  response.headers.set('CDN-Cache-Control', 'no-store');
  response.headers.set('Vercel-CDN-Cache-Control', 'no-store');
  response.headers.set('Pragma', 'no-cache');
  response.headers.set('Vary', 'Cookie');
  return response;
}

export async function proxy(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (await verifySessionToken(token)) {
    const path = request.nextUrl.pathname;
    const isModelAsset = path.startsWith('/models/') && path !== '/models/manifest.json';
    return protectSessionResponse(NextResponse.next(), isModelAsset);
  }

  const loginUrl = new URL('/login', request.url);
  return protectSessionResponse(NextResponse.redirect(loginUrl));
}

export const config = {
  // Health must stay public so an external uptime monitor can detect a broken
  // app/database even when no browser session exists. The route itself exposes
  // only coarse readiness state and a short commit SHA. The Wi-Fi sensing ingest
  // route is called by a paired ESP32-C6, not a browser, and authenticates each
  // request with its own device token instead of a session. The Messenger
  // webhook is called by Meta and checks Meta's HMAC signature itself
  // (app/api/messenger/webhook). iOS fetches the
  // home-screen icon on its own, so it must not be redirected to /login either;
  // browsers fetch the web app manifest without cookies, so it and its icon too.
  //
  // Each exclusion ends at a boundary. The lookahead used to be a bare prefix,
  // so `/loginX`, `/api/healthz` or a future `/api/auth/login-history` skipped
  // the proxy too. `/login` also allows its own RSC transport forms (`.rsc`,
  // `.segments/...`) so client navigation to the login page is not redirected
  // to itself. _next/static and _next/image stay prefixes: Next owns them and no
  // app route can live there. lib/http/proxy-matcher.test.ts compiles this the
  // way Next does and checks which paths stay public.
  matcher: ["/((?!_next/static/|_next/image$|_next/image/|favicon\\.svg$|apple-touch-icon\\.png$|icon-512\\.png$|manifest\\.webmanifest$|og\\.png$|login$|login/$|login\\.rsc$|login\\.segments/|api/auth/login$|api/auth/login/$|api/auth/session$|api/auth/session/$|api/health$|api/health/$|api/wifi-sensing/ingest$|api/wifi-sensing/ingest/$|api/messenger/webhook$|api/messenger/webhook/$).*)"],
};
