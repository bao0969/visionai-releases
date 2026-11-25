import { NextResponse } from 'next/server.js';
import { createHmac } from 'node:crypto';
import { createDatabaseAdapter } from '../../../lib/db/adapter.ts';
import { redactSecrets } from '../../../lib/redact.ts';

export const runtime = 'nodejs';

const noStoreHeaders = {
  'Cache-Control': 'no-store, max-age=0',
  Pragma: 'no-cache',
};

function buildCommit() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA?.trim();
  return sha ? sha.slice(0, 12) : null;
}

function safeFailureDetail(error: unknown) {
  if (!(error instanceof Error)) return 'unknown error';
  const cause = error.cause;
  const detail = cause instanceof Error
    ? cause.message
    : typeof cause === 'string'
      ? cause
      : error.message;
  return redactSecrets(detail, [process.env.TURSO_DATABASE_URL, process.env.TURSO_AUTH_TOKEN]);
}

/**
 * Public readiness probe for uptime monitors.
 *
 * It deliberately returns only coarse status, the database backend kind and a
 * short build SHA. No configuration values, database URL, token, table names or
 * row data leave the server. A real `SELECT 1` is used so "healthy" means the
 * persistence layer is reachable, not merely configured.
 */
export async function GET(request?: Request) {
  let database: ReturnType<typeof createDatabaseAdapter> | undefined;
  try {
    database = createDatabaseAdapter({ localFilename: ':memory:' });
    await database.execute({ sql: 'SELECT 1 AS ok' });
    const nonce = request?.headers.get('x-visionai-desktop-nonce');
    const key = process.env.VISIONAI_DESKTOP_PROBE_KEY;
    const desktopProof = process.env.VISIONAI_DESKTOP_LOOPBACK === '1' && process.env.VERCEL !== '1'
      && key && nonce && /^[a-f\d]{64}$/.test(nonce)
      ? createHmac('sha256', key).update(nonce).digest('hex')
      : undefined;
    return NextResponse.json({
      status: 'ok',
      database: 'ok',
      backend: database.kind,
      commit: buildCommit(),
      checked_at: new Date().toISOString(),
    }, { headers: desktopProof ? { ...noStoreHeaders, 'X-VisionAI-Desktop-Proof': desktopProof } : noStoreHeaders });
  } catch (error) {
    // Useful enough for Vercel logs, but never let a third-party client echo a
    // Turso URL/token into logs or the HTTP response.
    console.error('[health] database readiness check failed.', {
      detail: safeFailureDetail(error),
    });
    return NextResponse.json({
      status: 'degraded',
      database: 'unavailable',
      commit: buildCommit(),
      checked_at: new Date().toISOString(),
    }, {
      status: 503,
      headers: { ...noStoreHeaders, 'Retry-After': '30' },
    });
  } finally {
    database?.close();
  }
}
