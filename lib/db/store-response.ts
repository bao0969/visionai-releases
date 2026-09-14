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

export const STORE_UNAVAILABLE_REASON = 'store-unavailable';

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
    // message because that message may reach a response body; the cause can
    // quote the database URL or token, so it goes to the platform log and
    // nowhere near the client.
    console.error(`[${scope}] kho dữ liệu không sẵn sàng.`, {
      error: error.message,
      cause: error.cause instanceof Error ? error.cause.message : error.cause,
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
