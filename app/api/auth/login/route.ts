import { NextRequest, NextResponse } from 'next/server';
import { verifyPassword } from '@/lib/password';
import { createSessionToken, SESSION_COOKIE, SESSION_MAX_AGE_SECONDS } from '@/lib/session';
import { trustedClientAddress } from '@/app/trusted-client-address';

export const runtime = 'nodejs';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MILLISECONDS = 5 * 60 * 1000;
const MAX_TRACKED_ADDRESSES = 2_000;
const MAX_BODY_BYTES = 1_024;
const attempts = new Map<string, { failures: number; lockedUntil: number; lastFailureAt: number }>();

const noStoreHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

function activeLockout(address: string): number {
  const record = attempts.get(address);
  const now = Date.now();
  if (!record) return 0;
  if (record.lockedUntil > now) {
    return Math.ceil((record.lockedUntil - now) / 1000);
  }
  if (now - record.lastFailureAt >= LOCKOUT_MILLISECONDS) {
    attempts.delete(address);
    return 0;
  }
  return 0;
}

function recordFailure(address: string): number {
  const now = Date.now();
  const previous = attempts.get(address);
  const failures = previous && now - previous.lastFailureAt < LOCKOUT_MILLISECONDS ? previous.failures + 1 : 1;
  const lockedUntil = failures >= MAX_FAILED_ATTEMPTS ? now + LOCKOUT_MILLISECONDS : 0;
  if (!attempts.has(address) && attempts.size >= MAX_TRACKED_ADDRESSES) {
    const oldestAddress = attempts.keys().next().value as string | undefined;
    if (oldestAddress) attempts.delete(oldestAddress);
  }
  attempts.delete(address);
  attempts.set(address, { failures, lockedUntil, lastFailureAt: now });
  return Math.max(0, MAX_FAILED_ATTEMPTS - failures);
}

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
  const lockedFor = activeLockout(address);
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

  if (!(await verifyPassword(password))) {
    const attemptsLeft = recordFailure(address);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const error = attemptsLeft
      ? `Mật khẩu không đúng. Còn ${attemptsLeft} lần thử.`
      : 'Đã nhập sai quá nhiều lần. Tài khoản tạm khóa 5 phút.';
    return NextResponse.json(
      { error },
      { status: attemptsLeft ? 401 : 429, headers: attemptsLeft ? noStoreHeaders : { ...noStoreHeaders, 'Retry-After': '300' } },
    );
  }

  attempts.delete(address);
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
