import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabaseAdapter } from '../db/adapter.ts';
import { authenticateDevice, createDevice, ingestBatch, MAX_DEVICES } from './remote-store.ts';
import {
  adoptCandidate, CANDIDATE_TTL_MS, CANDIDATE_WRITE_INTERVAL_MS, listCandidates, MAX_CANDIDATES, recordRefusedPost,
} from './candidates.ts';

const memory = async () => {
  const db = createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
  await createDevice(db, 0).then(d => db.execute({ sql: 'DELETE FROM wifi_sensing_devices WHERE id = ?', args: [d.id] }));
  return db;
};
const status = '{"type":"status","protocolVersion":1,"seq":2,"timeMs":1000,"wifi":"connected","rssi":-55,"channel":10,"csiEnabled":true,"firmwareVersion":"0.6.0","csiPackets":40,"dropped":0,"pps":40}';
const body = { lines: [status] };
const ID = 'esp-0123456789ab';
const TOKEN_A = 'A'.repeat(43);
const TOKEN_B = 'B'.repeat(43);

test('a refused post with protocol lines becomes a candidate; its token is never stored', async () => {
  const db = await memory();
  assert.equal(await recordRefusedPost(db, ID, TOKEN_A, body, 10_000), 'recorded');
  const [candidate] = await listCandidates(db, 10_000);
  assert.equal(candidate.deviceId, ID);
  assert.equal(candidate.reason, 'unknown_device');
  assert.equal(candidate.adoptable, true);
  assert.equal(candidate.firmwareVersion, '0.6.0');
  const stored = JSON.stringify((await db.execute({ sql: 'SELECT * FROM wifi_sensing_candidates' })).rows);
  assert.ok(!stored.includes(TOKEN_A), 'only the hash is kept');
});

test('nothing is recorded without a well-formed id, token and at least one protocol line', async () => {
  const db = await memory();
  assert.equal(await recordRefusedPost(db, 'esp-zz', TOKEN_A, body, 1), 'bad-device-id');
  assert.equal(await recordRefusedPost(db, ID, 'short', body, 1), 'bad-token');
  assert.equal(await recordRefusedPost(db, ID, TOKEN_A, { lines: ['# log', '{"type":"x"}'] }, 1), 'no-protocol-lines');
  assert.equal(await recordRefusedPost(db, ID, TOKEN_A, 'junk', 1), 'no-protocol-lines');
  assert.deepEqual(await listCandidates(db, 1), []);
});

test('a candidate is rewritten at most once a minute, and only ten are kept for an hour', async () => {
  const db = await memory();
  await recordRefusedPost(db, ID, TOKEN_A, body, 10_000);
  assert.equal(await recordRefusedPost(db, ID, TOKEN_A, body, 20_000), 'cooldown', 'inside the minute: no write');
  assert.equal(await recordRefusedPost(db, ID, TOKEN_A, body, 10_000 + CANDIDATE_WRITE_INTERVAL_MS), 'recorded');
  assert.equal((await listCandidates(db, 80_000))[0].attempts, 2);
  for (let i = 0; i < MAX_CANDIDATES + 5; i++) {
    await recordRefusedPost(db, `esp-${String(i).padStart(12, '0')}`, TOKEN_A, body, 100_000 + i);
  }
  assert.equal((await listCandidates(db, 100_100)).length, MAX_CANDIDATES);
  assert.deepEqual(await listCandidates(db, 100_100 + CANDIDATE_TTL_MS + 1), [], 'an hour without traffic expires them');
});

test('a candidate pushed out of the ten kept is still not rewritten within its minute', async () => {
  const db = await memory();
  await recordRefusedPost(db, ID, TOKEN_A, body, 10_000);
  for (let i = 0; i < MAX_CANDIDATES; i++) await recordRefusedPost(db, `esp-${String(i).padStart(12, '0')}`, TOKEN_A, body, 10_001 + i);
  assert.ok(!(await listCandidates(db, 10_020)).some(c => c.deviceId === ID), 'evicted from the list');
  assert.equal(await recordRefusedPost(db, ID, TOKEN_A, body, 10_020), 'cooldown', 'its reservation still holds');
});

test('adopting the shown candidate admits that board, unarmed; the handle is single-use', async () => {
  const db = await memory();
  await recordRefusedPost(db, ID, TOKEN_A, body, 10_000);
  const [candidate] = await listCandidates(db, 10_000);
  assert.equal(await adoptCandidate(db, candidate.handle, 11_000), 'adopted');
  assert.equal(await authenticateDevice(db, ID, TOKEN_A, 12_000), true, 'the board\'s next post is accepted');
  assert.equal(await authenticateDevice(db, ID, TOKEN_B, 12_000), false);
  assert.deepEqual(await listCandidates(db, 11_000), []);
  assert.equal(await adoptCandidate(db, candidate.handle, 12_000), 'stale');
  const monitor = await db.execute({ sql: 'SELECT armed FROM wifi_sensing_monitor WHERE device_id = ?', args: [ID] });
  assert.equal(monitor.rows.length, 0, 'no monitor state carried over: it starts disarmed');
});

test('a sender that swaps the token after the owner saw the candidate cannot be adopted with the old handle', async () => {
  const db = await memory();
  await recordRefusedPost(db, ID, TOKEN_A, body, 10_000);
  const [shown] = await listCandidates(db, 10_000);
  await recordRefusedPost(db, ID, TOKEN_B, body, 10_000 + CANDIDATE_WRITE_INTERVAL_MS);
  assert.equal(await adoptCandidate(db, shown.handle, 75_000), 'stale');
  assert.equal(await authenticateDevice(db, ID, TOKEN_B, 76_000), false);
});

test('an existing board with a different token is diagnosis only, and a full house is refused', async () => {
  const db = await memory();
  const board = await createDevice(db, 1000);
  await recordRefusedPost(db, board.id, TOKEN_A, body, 10_000);
  const [mismatch] = await listCandidates(db, 10_000);
  assert.equal(mismatch.reason, 'token_mismatch');
  assert.equal(mismatch.adoptable, false);
  assert.equal(await adoptCandidate(db, mismatch.handle, 11_000), 'exists');
  assert.equal(await authenticateDevice(db, board.id, board.token, 12_000), true, 'the real credential is untouched');
  for (let i = 1; i < MAX_DEVICES; i++) {
    const other = await createDevice(db, 2000 + i);
    await ingestBatch(db, other.id, { lines: [status], status }, 3000 + i);
  }
  await recordRefusedPost(db, ID, TOKEN_A, body, 20_000);
  const fresh = (await listCandidates(db, 20_000)).find(c => c.deviceId === ID)!;
  assert.equal(await adoptCandidate(db, fresh.handle, 21_000), 'full');
});
