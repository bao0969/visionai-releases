/**
 * Answer a request whose data lives in the persistence layer.
 *
 * Every route that touched the alert or video-event store called it without a
 * catch, so a store that could not start — the usual case being a Vercel
 * deployment with no Turso credentials configured — escaped as an unhandled
 * exception. The browser got a bare 500 with no body, the operator got a blank
 * panel, and nothing anywhere said which of "not configured", "bad token" or
 * "cannot reach the database" had happened.
 *
 * An unavailable store is a 503 with a reason the client can branch on. Anything
 * else is rethrown: a genuine bug should still surface as a 500 rather than be
 * disguised as a capacity problem.
 */

import { NextResponse } from 'next/server.js';
import { DatabaseUnavailableError } from './adapter.ts';
import { redactSecrets } from '../redact.ts';

export const STORE_UNAVAILABLE_REASON = 'store-unavailable';

/** Third-party database errors may quote the request URL or auth token. Keep the
 * useful failure detail in server logs, but never let the credential itself be
 * what reaches Vercel logging. */
function safeStoreCause(error: DatabaseUnavailableError) {
  const cause = error.cause;
  const detail = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  if (!detail) return undefined;
  return redactSecrets(detail, [
    process.env.TURSO_AUTH_TOKEN,
    process.env.TURSO_DATABASE_URL,
  ]);
}

export async function respondWithStore(
  scope: string,
  headers: Record<string, string>,
  work: () => Promise<NextResponse>,
): Promise<NextResponse> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
    // Server-side only. The adapter keeps third-party text out of the error
    // message because that message may reach a response body. The detail on
    // `cause` is useful diagnostically, but it must be redacted before it is
    // written to platform logs because client libraries can echo their config.
    console.error(`[${scope}] kho dữ liệu không sẵn sàng.`, {
      error: error.message,
      cause: safeStoreCause(error),
    });
    return NextResponse.json(
      {
        error: 'Kho dữ liệu chưa sẵn sàng nên không đọc/ghi được lịch sử. '
          + 'Kiểm tra cấu hình TURSO_DATABASE_URL và TURSO_AUTH_TOKEN của bản triển khai.',
        reason: STORE_UNAVAILABLE_REASON,
      },
      { status: 503, headers },
    );
  }
}
