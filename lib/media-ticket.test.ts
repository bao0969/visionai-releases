import assert from 'node:assert/strict';
import test from 'node:test';
import { issueMediaTicket, openMediaTicket } from './media-ticket.ts';

const originalSecret = process.env.VISIONAI_SESSION_SECRET;

function withSecret<T>(fn: () => T) {
  process.env.VISIONAI_SESSION_SECRET = 'test-secret-that-is-long-enough-for-visionai-123456789';
  try {
    return fn();
  } finally {
    if (originalSecret === undefined) delete process.env.VISIONAI_SESSION_SECRET;
    else process.env.VISIONAI_SESSION_SECRET = originalSecret;
  }
}

const SESSION_A = 1_700_000_000_000;
const SESSION_B = 1_700_000_500_000;

test('media ticket hides the upstream signed URL and round-trips for the same session', () => withSecret(() => {
  const upstream = 'https://stream.example.easy4ipcloud.com/live/index.m3u8?token=super-sensitive-upstream-token';
  const ticket = issueMediaTicket(upstream, SESSION_A);

  assert.equal(ticket.includes('easy4ipcloud'), false);
  assert.equal(ticket.includes('super-sensitive-upstream-token'), false);
  assert.equal(openMediaTicket(ticket, SESSION_A), upstream);
}));

// The dashboard renews the session cookie every 60 seconds, which replaces the
// token string while the session continues. Binding to that string made every
// outstanding ticket — including the player's own playlist ticket — 502 on each
// heartbeat, which read as an Imou outage for months.
test('media ticket survives renewal of the session it belongs to', () => withSecret(() => {
  const upstream = 'https://stream.example.easy4ipcloud.com/live/index.m3u8';
  const ticket = issueMediaTicket(upstream, SESSION_A);
  assert.equal(openMediaTicket(ticket, SESSION_A), upstream);
  // A renewal reuses issuedAt, so the same session still opens the same ticket.
  assert.equal(openMediaTicket(ticket, SESSION_A), upstream);
}));

test('media ticket cannot be replayed from another session', () => withSecret(() => {
  const ticket = issueMediaTicket('https://stream.example.easy4ipcloud.com/live/index.m3u8', SESSION_A);
  assert.throws(() => openMediaTicket(ticket, SESSION_B), /không hợp lệ|hết hạn/i);
}));

test('media ticket rejects a session identity that is not a real timestamp', () => withSecret(() => {
  assert.throws(
    () => issueMediaTicket('https://stream.example.easy4ipcloud.com/live/index.m3u8', 0),
    /Phiên đăng nhập/i,
  );
  assert.throws(
    () => issueMediaTicket('https://stream.example.easy4ipcloud.com/live/index.m3u8', Number.NaN),
    /Phiên đăng nhập/i,
  );
}));

test('tampered media ticket is rejected', () => withSecret(() => {
  const ticket = issueMediaTicket('https://stream.example.easy4ipcloud.com/live/index.m3u8', SESSION_A);
  const [version, iv, tag, encrypted] = ticket.split('.');
  const replacement = encrypted[0] === 'A' ? 'B' : 'A';
  const tampered = [version, iv, tag, `${replacement}${encrypted.slice(1)}`].join('.');
  assert.throws(() => openMediaTicket(tampered, SESSION_A), /không hợp lệ|hết hạn/i);
}));

test('media ticket requires a strong server-side session secret', () => {
  process.env.VISIONAI_SESSION_SECRET = 'short';
  try {
    assert.throws(
      () => issueMediaTicket('https://stream.example.easy4ipcloud.com/live/index.m3u8', SESSION_A),
      /khóa bảo mật/i,
    );
  } finally {
    if (originalSecret === undefined) delete process.env.VISIONAI_SESSION_SECRET;
    else process.env.VISIONAI_SESSION_SECRET = originalSecret;
  }
});
