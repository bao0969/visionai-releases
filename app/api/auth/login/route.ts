import { NextRequest, NextResponse } from 'next/server.js';
import { verifyPassword } from '../../../../lib/password.ts';
import { createSessionToken, SESSION_COOKIE, SESSION_MAX_AGE_SECONDS } from '../../../../lib/session.ts';
import { trustedClientAddress } from '../../../trusted-client-address.ts';
// The failed-attempt ledger lives in the shared database, not in this module's
// scope: on serverless every instance had its own Map, so the five-attempt
// budget was really five per instance and a cold start forgot an active lockout.
import {
  clearLoginFailures,
  LoginThrottleUnavailableError,
  loginLockoutSeconds,
  recordLoginFailure,
} from '../../../../lib/auth/login-throttle-store.ts';
import { LOCKOUT_MILLISECONDS, MAX_FAILED_ATTEMPTS } from '../../../../lib/auth/login-throttle.ts';

export const runtime = 'nodejs';

const MAX_BODY_BYTES = 1_024;

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

function requestComesFromThisSite(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** The attempt ledger is unreachable and this deployment may not count per
 * process. Refusing every attempt is the safe direction when the thing that
 * limits attempts is the thing that is broken. */
function throttleUnavailable(error: unknown) {
  return NextResponse.json(
    {
      error: error instanceof LoginThrottleUnavailableError
        ? error.message
        : 'Không kiểm tra được số lần đăng nhập sai. Thử lại sau.',
    },
    { status: 503, headers: { ...noStoreHeaders, 'Retry-After': '30' } },
  );
}

export async function POST(request: NextRequest) {
  if (!requestComesFromThisSite(request)) {
    return NextResponse.json({ error: 'Yêu cầu không hợp lệ.' }, { status: 403, headers: noStoreHeaders });
  }

  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return NextResponse.json({ error: 'Kiểu dữ liệu đăng nhập không hợp lệ.' }, { status: 415, headers: noStoreHeaders });
  }

  const contentLength = Number(request.headers.get('content-length') || '0');
  if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Dữ liệu đăng nhập quá lớn.' }, { status: 413, headers: noStoreHeaders });
  }

  const client = trustedClientAddress(request.headers);
  if (!client.trusted) {
    return NextResponse.json(
      { error: 'Không thể xác minh nguồn yêu cầu đăng nhập.' },
      { status: 503, headers: { ...noStoreHeaders, 'Retry-After': '60' } },
    );
  }
  const address = client.address;
  let lockedFor: number;
  try {
    lockedFor = await loginLockoutSeconds(address);
  } catch (error) {
    return throttleUnavailable(error);
  }
  if (lockedFor) {
    return NextResponse.json(
      { error: `Đã nhập sai quá nhiều lần. Vui lòng thử lại sau ${Math.ceil(lockedFor / 60)} phút.` },
      { status: 429, headers: { ...noStoreHeaders, 'Retry-After': String(lockedFor) } },
    );
  }

  let password = '';
  try {
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
      return NextResponse.json({ error: 'Dữ liệu đăng nhập quá lớn.' }, { status: 413, headers: noStoreHeaders });
    }
    const body = JSON.parse(rawBody) as { password?: unknown };
    password = typeof body.password === 'string' ? body.password : '';
  } catch {
    return NextResponse.json({ error: 'Dữ liệu đăng nhập không hợp lệ.' }, { status: 400, headers: noStoreHeaders });
  }

  // The attempt is counted before the password is checked. Counting only the
  // failures afterwards let a burst of concurrent requests all pass the lockout
  // check above before the fifth failure was written, so every password in the
  // burst was tried. A correct password clears the count below.
  let attemptsLeft: number;
  let lockedForSeconds: number;
  let attempt: number;
  try {
    ({ attemptsLeft, lockedForSeconds, attempt } = await recordLoginFailure(address));
  } catch (error) {
    return throttleUnavailable(error);
  }
  if (attempt > MAX_FAILED_ATTEMPTS) {
    return NextResponse.json(
      { error: `Đã nhập sai quá nhiều lần. Vui lòng thử lại sau ${Math.ceil((lockedForSeconds || LOCKOUT_MILLISECONDS / 1000) / 60)} phút.` },
      { status: 429, headers: { ...noStoreHeaders, 'Retry-After': String(lockedForSeconds || LOCKOUT_MILLISECONDS / 1000) } },
    );
  }

  if (!(await verifyPassword(password))) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    const error = attemptsLeft
      ? `Mật khẩu không đúng. Còn ${attemptsLeft} lần thử.`
      : `Đã nhập sai quá nhiều lần. Tài khoản tạm khóa ${LOCKOUT_MILLISECONDS / 60_000} phút.`;
    return NextResponse.json(
      { error },
      {
        status: attemptsLeft ? 401 : 429,
        headers: attemptsLeft
          ? noStoreHeaders
          : { ...noStoreHeaders, 'Retry-After': String(lockedForSeconds || LOCKOUT_MILLISECONDS / 1000) },
      },
    );
  }

  await clearLoginFailures(address);
  const response = NextResponse.json({ ok: true }, { headers: noStoreHeaders });
  response.cookies.set(SESSION_COOKIE, await createSessionToken(), {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  return response;
}
