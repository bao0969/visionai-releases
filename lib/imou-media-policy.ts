/**
 * What /api/imou/media may hand the browser, and how long it may wait.
 *
 * The proxy serves Imou's bytes from this site's own origin, where the page's
 * session cookie and CSP apply. Passing the upstream Content-Type through meant
 * an Imou node that answered `text/html` or `image/svg+xml` (an error page, a
 * captive portal, anything a compromised edge chose to send) would be rendered
 * as an active document at this origin. Segments are only ever read by the
 * player as bytes, so only media types are kept and everything else becomes
 * `application/octet-stream`, which no browser renders or executes.
 *
 * Kept free of Next and of fetch so it can be tested without either.
 */

/** One deadline for the whole upstream exchange, redirects and body included.
 * A live segment is a few seconds of video; twenty seconds is several segments'
 * worth of slack on a slow link, and still well inside the function's limit. */
export const IMOU_MEDIA_TIMEOUT_MS = 20_000;

const MEDIA_TYPES = new Set([
  'video/mp2t',
  'video/mp4',
  'video/iso.segment',
  'audio/aac',
  'audio/mp4',
  'audio/mpeg',
  'application/octet-stream',
]);

export const FALLBACK_MEDIA_TYPE = 'application/octet-stream';

/** The Content-Type to serve for a non-playlist upstream body. Parameters are
 * dropped; a type outside the media allow-list is served as opaque bytes. */
export function safeMediaContentType(upstream: string | null | undefined): string {
  const essence = (upstream ?? '').split(';')[0].trim().toLowerCase();
  return MEDIA_TYPES.has(essence) ? essence : FALLBACK_MEDIA_TYPE;
}

/** True for the abort a deadline signal raises (`AbortSignal.timeout`). */
export function isMediaTimeout(reason: unknown): boolean {
  // A DOMException, which is not an Error in every runtime: read the name only.
  const name = typeof reason === 'object' && reason !== null ? (reason as { name?: unknown }).name : undefined;
  return name === 'TimeoutError' || name === 'AbortError';
}
