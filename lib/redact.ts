/**
 * Remove secrets from text that is about to leave the server.
 *
 * Failure paths are where credentials escape, because they are the paths that
 * quote things back at you. A `fetch` rejection can carry the request URL, and
 * the Telegram bot token lives in that URL's path; a third-party client can
 * quote its own configuration into an error. Those strings then travel into a
 * response body, a log line or a report.
 *
 * Two layers, because neither is enough alone. Known values are struck out
 * exactly — the strongest guarantee available, since the caller knows what the
 * secret is. Patterns catch the rest: URL userinfo, the usual query-parameter
 * spellings, and Telegram's `/bot<id>:<token>/` path segment.
 *
 * `electron/stream-sessions.ts` carries its own `redactCredentials` for FFmpeg
 * output. The two are deliberately separate modules: the desktop main process
 * compiles under its own tsconfig and does not import from `lib/`.
 */

/** Shorter than this and striking the value out would corrupt unrelated text —
 * a numeric chat id, say, would blank out digits everywhere it appeared. */
const MIN_REDACTABLE_LENGTH = 8;

export function redactSecrets(
  text: string,
  knownSecrets: ReadonlyArray<string | undefined | null> = [],
): string {
  let redacted = text;
  for (const secret of knownSecrets) {
    if (typeof secret === 'string' && secret.length >= MIN_REDACTABLE_LENGTH) {
      redacted = redacted.split(secret).join('***');
    }
  }
  return redacted
    // scheme://user:pass@host and scheme://user@host
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/gi, '$1***@')
    // ?password=… &access_token=… and the usual spellings
    .replace(
      /((?:[?&])(?:password|passwd|pwd|pass|token|auth|secret|key|apikey|api_key|access_token|accesstoken)=)[^&\s]*/gi,
      '$1***',
    )
    // Telegram puts the bot token in the path: /bot<id>:<token>/sendPhoto
    .replace(/\/bot\d+:[A-Za-z0-9_-]+/g, '/bot***');
}

/** The message of an unknown thrown value, with secrets removed. Falls back to
 * `fallback` rather than stringifying something that was never meant to be read
 * by a person. */
export function redactedErrorMessage(
  error: unknown,
  fallback: string,
  knownSecrets: ReadonlyArray<string | undefined | null> = [],
): string {
  if (!(error instanceof Error) || !error.message) return fallback;
  return redactSecrets(error.message, knownSecrets) || fallback;
}
