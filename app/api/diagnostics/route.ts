import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '@/lib/http/same-origin';
import { collectDiagnostics } from '@/lib/diagnostics/collect';
import { readRuntimeTelemetry, runtimeTelemetryDatabase } from '@/lib/diagnostics/telemetry';

export const runtime = 'nodejs';

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

/**
 * Operator-only diagnostics.
 *
 * ## Why this is not "admin-only"
 *
 * There is no role model in this application and this endpoint does not invent
 * one. Authentication is a single shared password (`VISIONAI_PASSWORD_HASH`)
 * against one account, so "authenticated" and "administrator" are the same
 * principal. Adding an `isAdmin` check against a system with one account would
 * be a comment pretending to be a control.
 *
 * If a second, lower-privileged account is ever introduced, this endpoint must
 * gain a real authorization check before that account exists — not after. That
 * is the condition to watch for, written here rather than in a ticket.
 *
 * ## Why GET is origin-checked
 *
 * Unusually for a read, because this one is worth it: the response describes
 * infrastructure, and a same-origin check costs nothing. `SameSite=Strict`
 * already stops a hostile page sending the cookie; browsers do not send `Origin`
 * on GET, so the check is applied to the `Origin`-when-present case only — a
 * cross-site `fetch()` that does set it is refused, and a normal top-level
 * navigation without one still works.
 */
export async function GET(request: NextRequest) {
  const origin = request.headers.get('origin');
  if (origin && !isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, {
      status: CROSS_ORIGIN_REJECTION.status,
      headers: CROSS_ORIGIN_REJECTION.headers,
    });
  }

  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }

  let manifest: Record<string, never> = {};
  try {
    const raw = await readFile(path.join(process.cwd(), 'public', 'models', 'manifest.json'), 'utf8');
    manifest = JSON.parse(raw);
  } catch {
    // A missing manifest is itself diagnostic information. Report the rest
    // rather than failing the call: the caller is most likely here because
    // something is already wrong.
  }

  let telemetry: Parameters<typeof collectDiagnostics>[1];
  try {
    telemetry = {
      available: true,
      snapshots: await readRuntimeTelemetry(await runtimeTelemetryDatabase()),
    };
  } catch {
    telemetry = {
      available: false,
      snapshots: [],
      failure: 'Kho telemetry tạm thời không sẵn sàng.',
    };
  }
  const diagnostics = await collectDiagnostics(manifest, telemetry);
  // 503 when the database is unreachable, so an operator scripting against this
  // sees the failure in the status line and not only in the body.
  return NextResponse.json(diagnostics, {
    status: diagnostics.status === 'ok' ? 200 : 503,
    headers: noStoreHeaders,
  });
}
