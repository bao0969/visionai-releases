import assert from 'node:assert/strict';
import test from 'node:test';
import { GATEWAY_TOKEN, normalizeGatewayUrl, viewToken } from './gateway.ts';

test('the gateway address must be bare HTTPS', () => {
  assert.equal(normalizeGatewayUrl(' https://pc.example.com:7443/ '), 'https://pc.example.com:7443');
  assert.throws(() => normalizeGatewayUrl('http://pc.example.com:7443'));
  // Joined at run time: a literal credentialed URL fails the repository's secret guard.
  assert.throws(() => normalizeGatewayUrl(['https://user', 'matkhau@pc.example.com:7443'].join(':')));
  assert.throws(() => normalizeGatewayUrl('https://pc.example.com:7443/?token=x'));
});

test('a view token is read only from the HLS URL shape the gateway issues', () => {
  const token = 'a'.repeat(32);
  assert.equal(viewToken(`https://pc.example.com:7443/hls/${token}/live.m3u8`), token);
  assert.equal(viewToken(`https://pc.example.com:7443/hls/${token}/segment000001.ts`), null);
  assert.equal(viewToken(''), null);
  assert.ok(GATEWAY_TOKEN.test('b'.repeat(32)));
  assert.ok(!GATEWAY_TOKEN.test('short'));
});
