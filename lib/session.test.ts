import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionToken, readSessionToken, verifySessionToken } from './session.ts';

const SECRET_A = 'a'.repeat(32) + '-session-test-placeholder';
const SECRET_B = 'b'.repeat(32) + '-session-test-placeholder';

async function withSecret(secret: string | undefined, run: () => Promise<void>) {
  const original = process.env.VISIONAI_SESSION_SECRET;
  if (secret === undefined) delete process.env.VISIONAI_SESSION_SECRET;
  else process.env.VISIONAI_SESSION_SECRET = secret;
  try { await run(); }
  finally {
    if (original === undefined) delete process.env.VISIONAI_SESSION_SECRET;
    else process.env.VISIONAI_SESSION_SECRET = original;
  }
}

test('a token signed with the configured secret verifies and keeps its issue time', () => withSecret(SECRET_A, async () => {
  const issuedAt = Date.now() - 5_000;
  const token = await createSessionToken(issuedAt);
  assert.equal(await verifySessionToken(token), true);
  assert.deepEqual(await readSessionToken(token), { issuedAt });
}));

test('rotating the secret invalidates tokens signed with the old one', async () => {
  let token = '';
  await withSecret(SECRET_A, async () => { token = await createSessionToken(); });
  await withSecret(SECRET_B, async () => { assert.equal(await verifySessionToken(token), false); });
  await withSecret(SECRET_A, async () => { assert.equal(await verifySessionToken(token), true); });
});

test('a tampered, missing or unsigned-for token is refused', () => withSecret(SECRET_A, async () => {
  const token = await createSessionToken();
  const [issuedAt, expiresAt, nonce, signature] = token.split('.');
  const forged = `${Number(issuedAt) - 1}.${expiresAt}.${nonce}.${signature}`;
  assert.equal(await verifySessionToken(forged), false);
  assert.equal(await verifySessionToken(undefined), false);
  assert.equal(await verifySessionToken('x'.repeat(300)), false);
  await withSecret('too-short', async () => {
    assert.equal(await verifySessionToken(token), false);
    await assert.rejects(createSessionToken());
  });
}));
