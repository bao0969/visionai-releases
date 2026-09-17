/**
 * One same-origin check for every route that changes something.
 *
 * `__Host-visionai_session` is `SameSite=Strict`, so a cross-site form post does
 * not carry it and the request arrives unauthenticated. That is a real defence
 * and it is currently the only one: every mutating route except login and logout
 * trusts the cookie alone. The two that do check wrote the comparison inline,
 * which is how the others came to be written without it.
 *
 * Keeping the cookie policy as the sole barrier means one edit — a `SameSite`
 * loosened to `Lax` to fix some redirect, a route moved behind a proxy that
 * re-issues cookies — silently removes CSRF protection from the whole API with
 * nothing failing. This is the second barrier, applied in one place so a new
 * route inherits it by using the helper rather than by remembering the rule.
 *
 * Every caller is a browser: these routes authenticate by session cookie and
 * nothing machine-to-machine holds one. Browsers send `Origin` on every request
 * whose method is not GET or HEAD, including same-origin ones — which the login
 * route has depended on in production since it was written.
 */

/** Just enough of NextRequest to test this without one. */
type OriginHeaders = Readonly<{ get(name: string): string | null }>;

export function isSameOriginRequest(headers: OriginHeaders): boolean {
  const origin = headers.get('origin');
  const host = headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    // An unparseable Origin is not a same-origin request. Treating it as one
    // would make the check bypassable by sending garbage.
    return false;
  }
}

/** The body every route returns for a cross-origin attempt. Deliberately says
 * nothing about why: a CSRF probe should not learn whether the route exists or
 * whether the session was valid. */
export const CROSS_ORIGIN_REJECTION = Object.freeze({
  status: 403 as const,
  body: Object.freeze({ error: 'Yêu cầu không hợp lệ.' }),
  headers: Object.freeze({ 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' }),
});
