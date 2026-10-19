import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabaseAdapter, type DatabaseAdapter } from '../db/adapter.ts';
import {
  ACTIVE_INTERVAL_MS,
  authenticateDevice,
  authenticateDeviceForIngest,
  BATCH_RETENTION_MS,
  createDevice,
  DeviceCapacityError,
  PENDING_PAIRING_TTL_MS,
  deleteDevice,
  ingestBatch,
  listDevices,
  MAX_DEVICES,
  parseIngestBody,
  readBatches,
} from './remote-store.ts';

const memory = () => createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
const status = '{"type":"status","protocolVersion":1,"seq":2,"timeMs":1000,"wifi":"connected","rssi":-55,"channel":10,"csiEnabled":true,"firmwareVersion":"0.6.0","csiPackets":40,"dropped":0,"pps":40}';
const frame = (seq: number) => `{"type":"csi_features","protocolVersion":1,"seq":${seq},"timeMs":${seq * 200},"csiPackets":${seq * 9},"windowPackets":9,"dropped":0,"rssi":-55,"channel":10,"csiLen":512,"pps":45,"jitter":0.02,"jitterSlow":0.03,"amplitude":[1,2,3,4,5,6,7,8]}`;

test('pairing returns a token once and stores only its hash', async () => {
  const db = memory();
  const { id, token } = await createDevice(db, 1000);
  assert.match(id, /^esp-[0-9a-f]{12}$/);
  assert.equal(token.length, 43);
  const stored = (await db.execute({ sql: 'SELECT token_hash FROM wifi_sensing_devices' })).rows[0].token_hash;
  assert.notEqual(stored, token);
  assert.equal(String(stored).length, 64);
  assert.equal(await authenticateDevice(db, id, token, 2000), true);
  assert.equal(await authenticateDevice(db, id, token, 1000 + PENDING_PAIRING_TTL_MS + 1), false, 'an unused pairing expires');
  // Always a different character: the last character of a 32-byte base64url
  // token takes one of only 16 values, so overwriting it with a fixed 'A' left
  // the token unchanged in about one run in sixteen and failed CI at random.
  const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'E' : 'A'}`;
  assert.notEqual(tampered, token);
  assert.equal(await authenticateDevice(db, id, tampered), false);
  assert.equal(await authenticateDevice(db, 'esp-000000000000', token), false);
  assert.equal(await authenticateDevice(db, "esp-' OR 1=1 --", token), false);
  db.close();
});

test('only protocol-v1 packets are accepted from a board', () => {
  const parsed = parseIngestBody({ lines: [status, frame(3), '# csi rx_cb=ESP_OK', '{bad', '{"type":"debug"}', 42] });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.lines.length, 2);
  assert.ok(parsed.status?.includes('"type":"status"'));
  assert.equal(parseIngestBody({ lines: Array(31).fill(frame(1)) }).ok, false);
  assert.equal(parseIngestBody({ lines: [], extra: 1 }).ok, false);
  assert.equal(parseIngestBody([status]).ok, false);
});

test('without a viewer the board only heartbeats; once watched, batches are stored and read in order', async () => {
  const db = memory();
  const { id } = await createDevice(db, 1000);
  const body = (n: number) => {
    const parsed = parseIngestBody({ lines: [status, frame(n)] });
    if (!parsed.ok) throw new Error('parse');
    return parsed;
  };
  assert.deepEqual(await ingestBatch(db, id, body(1), 10_000), { result: 'heartbeat', active: false });
  assert.equal((await listDevices(db))[0].lastSeenAt, 10_000);
  // A dashboard reads: the board becomes active on its next post.
  const empty = await readBatches(db, id, 0, 11_000);
  assert.equal(empty?.batches.length, 0);
  assert.deepEqual(await ingestBatch(db, id, body(2), 12_000), { result: 'stored', active: true });
  assert.deepEqual(await ingestBatch(db, id, body(3), 12_300), { result: 'rate_limited', active: true });
  await ingestBatch(db, id, body(4), 12_000 + ACTIVE_INTERVAL_MS);
  const read = await readBatches(db, id, 0, 14_500);
  assert.equal(read?.batches.length, 2);
  assert.ok(read?.batches[0].lines[1].includes('"seq":2'));
  const after = await readBatches(db, id, read!.batches[0].id, 14_600);
  assert.equal(after?.batches.length, 1);
  assert.ok(after?.batches[0].lines[1].includes('"seq":4'));
  // Batches expire after the retention window.
  const later = await readBatches(db, id, 0, 14_000 + BATCH_RETENTION_MS + 1);
  assert.equal(later?.batches.length, 0);
  db.close();
});

test('the device count is capped and unpairing revokes the token', async () => {
  const db = memory();
  const devices = [];
  for (let i = 0; i < MAX_DEVICES + 2; i++) devices.push(await createDevice(db, 1000 + i));
  assert.equal((await listDevices(db)).length, MAX_DEVICES);
  assert.equal(await authenticateDevice(db, devices[0].id, devices[0].token), false, 'oldest never-used pairing pruned');
  const newest = devices.at(-1)!;
  assert.equal(await deleteDevice(db, newest.id), true);
  assert.equal(await authenticateDevice(db, newest.id, newest.token), false);
  assert.equal(await readBatches(db, newest.id, 0), null);
  db.close();
});

test('retried or timed-out pairings never revoke a board that is posting', async () => {
  const db = memory();
  const board = await createDevice(db, 1000);
  await ingestBatch(db, board.id, { lines: [status], status }, 2000);
  // The owner retries pairing many times; none of those boards ever posts.
  for (let i = 0; i < MAX_DEVICES * 3; i++) await createDevice(db, 3000 + i);
  assert.equal(await authenticateDevice(db, board.id, board.token, 10_000), true, 'the working board keeps its token');
  assert.equal((await listDevices(db)).length, MAX_DEVICES);
  // Unused pairings expire after an hour on their own.
  await createDevice(db, 3100 + PENDING_PAIRING_TTL_MS);
  assert.equal((await listDevices(db)).length, 2);
  db.close();
});

test('with every slot used by boards that post, pairing is refused rather than evicting one', async () => {
  const db = memory();
  for (let i = 0; i < MAX_DEVICES; i++) {
    const device = await createDevice(db, 1000 + i);
    await ingestBatch(db, device.id, { lines: [status], status }, 2000 + i * 1000);
  }
  await assert.rejects(createDevice(db, 10_000), DeviceCapacityError);
  db.close();
});

test('pairings racing each other never exceed the cap', async () => {
  const db = memory();
  await Promise.allSettled(Array.from({ length: MAX_DEVICES * 2 }, (_, i) => createDevice(db, 1000 + i)));
  assert.ok((await listDevices(db)).length <= MAX_DEVICES);
  db.close();
});

/** Counts calls that would each be one round trip to Turso. */
function counted(db: DatabaseAdapter) {
  const calls = { count: 0 };
  const wrapped: DatabaseAdapter = {
    kind: db.kind,
    async execute(statement) { calls.count += 1; return db.execute(statement); },
    async batch(statements) { calls.count += 1; return db.batch(statements); },
    close() { db.close(); },
  };
  return { db: wrapped, calls };
}

test('a dashboard poll is one round trip and marks the device viewed at most every 20 s', async () => {
  const { db, calls } = counted(memory());
  const { id, token } = await createDevice(db, 1000);
  const viewedAt = async () => Number((await db.execute({
    sql: 'SELECT last_viewed_at FROM wifi_sensing_devices WHERE id = ?', args: [id],
  })).rows[0].last_viewed_at);

  calls.count = 0;
  assert.deepEqual(await readBatches(db, id, 0, 10_000), { batches: [], lastSeenAt: null, lastStatus: null });
  assert.equal(calls.count, 1);
  assert.equal(await viewedAt(), 10_000);
  await readBatches(db, id, 0, 25_000);
  assert.equal(await viewedAt(), 10_000, 'within 20 s the poll is not a write');
  await readBatches(db, id, 0, 30_000);
  assert.equal(await viewedAt(), 30_000);
  assert.equal(await readBatches(db, 'esp-000000000000', 0, 30_000), null);

  // A watched board's post: authentication carries the state ingest needs.
  calls.count = 0;
  const parsed = parseIngestBody({ lines: [status, frame(1)] });
  if (!parsed.ok) throw new Error('parse');
  const device = await authenticateDeviceForIngest(db, id, token, 31_000);
  assert.ok(device);
  assert.deepEqual(await ingestBatch(db, id, parsed, 31_000, device), { result: 'stored', active: true });
  assert.equal(calls.count, 2);
  assert.equal((await readBatches(db, id, 0, 31_500))?.batches.length, 1);
  db.close();
});
