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

test('media ticket hides the upstream signed URL and round-trips for the same session', () => withSecret(() => {
  const upstream = 'https://stream.example.easy4ipcloud.com/live/index.m3u8?token=super-sensitive-upstream-token';
  const session = 'signed-session-token-A';
  const ticket = issueMediaTicket(upstream, session);

  assert.equal(ticket.includes('easy4ipcloud'), false);
  assert.equal(ticket.includes('super-sensitive-upstream-token'), false);
  assert.equal(openMediaTicket(ticket, session), upstream);
}));

test('media ticket cannot be replayed from another session', () => withSecret(() => {
  const ticket = issueMediaTicket('https://stream.example.easy4ipcloud.com/live/index.m3u8', 'session-A');
  assert.throws(() => openMediaTicket(ticket, 'session-B'), /không hợp lệ|hết hạn/i);
}));

test('tampered media ticket is rejected', () => withSecret(() => {
  const ticket = issueMediaTicket('https://stream.example.easy4ipcloud.com/live/index.m3u8', 'session-A');
  const [version, iv, tag, encrypted] = ticket.split('.');
  const replacement = encrypted[0] === 'A' ? 'B' : 'A';
  const tampered = [version, iv, tag, `${replacement}${encrypted.slice(1)}`].join('.');
  assert.throws(() => openMediaTicket(tampered, 'session-A'), /không hợp lệ|hết hạn/i);
}));

test('media ticket requires a strong server-side session secret', () => {
  process.env.VISIONAI_SESSION_SECRET = 'short';
  try {
    assert.throws(
      () => issueMediaTicket('https://stream.example.easy4ipcloud.com/live/index.m3u8', 'session-A'),
      /khóa bảo mật/i,
    );
  } finally {
    if (originalSecret === undefined) delete process.env.VISIONAI_SESSION_SECRET;
    else process.env.VISIONAI_SESSION_SECRET = originalSecret;
  }
});
