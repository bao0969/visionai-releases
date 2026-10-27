import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabaseAdapter } from '../db/adapter.ts';
import {
  CLAIM_TTL_MS, claimDelivery, createInProcessDeliveryLedger, ensureDeliveryLedgerSchema, settleDelivery,
} from './delivery-ledger.ts';

const memory = async () => {
  const db = createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
  await ensureDeliveryLedgerSchema(db);
  return db;
};

test('a retried notification with the same key is not sent twice', async () => {
  const db = await memory();
  assert.equal(await claimDelivery(db, 'telegram:evt_1', 'sender', 1000), 'claimed');
  assert.equal(await claimDelivery(db, 'telegram:evt_1', 'sender', 1500), 'in-progress', 'a concurrent retry waits');
  await settleDelivery(db, 'telegram:evt_1', 'sender', true, 2000);
  assert.equal(await claimDelivery(db, 'telegram:evt_1', 'sender', 3000), 'already-sent');
});

test('concurrent claims: exactly one sender wins', async () => {
  const db = await memory();
  const outcomes = await Promise.all(Array.from({ length: 5 }, () => claimDelivery(db, 'telegram:evt_2', 'sender', 1000)));
  assert.equal(outcomes.filter(o => o === 'claimed').length, 1);
});

test('a failed send releases the key, and a dead sender\'s claim expires', async () => {
  const db = await memory();
  await claimDelivery(db, 'telegram:evt_3', 'sender', 1000);
  await settleDelivery(db, 'telegram:evt_3', 'sender', false, 1200);
  assert.equal(await claimDelivery(db, 'telegram:evt_3', 'sender', 1300), 'claimed', 'a retry may try again');
  assert.equal(await claimDelivery(db, 'telegram:evt_3', 'sender', 1300 + CLAIM_TTL_MS + 1), 'claimed', 'the stuck claim was taken over');
});

test('the in-process fallback keeps the same rules', () => {
  const ledger = createInProcessDeliveryLedger();
  assert.equal(ledger.claim('k', 'sender', 0), 'claimed');
  assert.equal(ledger.claim('k', 'sender', 10), 'in-progress');
  ledger.settle('k', 'sender', true, 20);
  assert.equal(ledger.claim('k', 'sender', 30), 'already-sent');
});

for (const oldSenderSucceeded of [true, false]) {
  test(`an expired sender cannot settle its successor's shared claim (${oldSenderSucceeded})`, async () => {
    const db = await memory();
    const takeover = CLAIM_TTL_MS + 1001;
    await claimDelivery(db, 'takeover', 'old', 1000);
    assert.equal(await claimDelivery(db, 'takeover', 'new', takeover), 'claimed');
    await settleDelivery(db, 'takeover', 'old', oldSenderSucceeded, takeover + 1);
    assert.equal(await claimDelivery(db, 'takeover', 'third', takeover + 2), 'in-progress');
    await settleDelivery(db, 'takeover', 'new', true, takeover + 3);
    await settleDelivery(db, 'takeover', 'old', false, takeover + 4);
    assert.equal(await claimDelivery(db, 'takeover', 'third', takeover + 5), 'already-sent');
  });

  test(`an expired sender cannot settle its successor's fallback claim (${oldSenderSucceeded})`, () => {
    const ledger = createInProcessDeliveryLedger();
    const takeover = CLAIM_TTL_MS + 1001;
    ledger.claim('k', 'old', 1000);
    assert.equal(ledger.claim('k', 'new', takeover), 'claimed');
    ledger.settle('k', 'old', oldSenderSucceeded, takeover + 1);
    assert.equal(ledger.claim('k', 'third', takeover + 2), 'in-progress');
    ledger.settle('k', 'new', true, takeover + 3);
    ledger.settle('k', 'old', false, takeover + 4);
    assert.equal(ledger.claim('k', 'third', takeover + 5), 'already-sent');
  });
}

test('the owner migration preserves existing sent keys and reclaims expired legacy claims', async () => {
  const db = createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
  await db.execute({ sql: 'CREATE TABLE notification_deliveries (key TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at INTEGER NOT NULL)' });
  await db.execute({ sql: "INSERT INTO notification_deliveries VALUES ('sent-key', 'sent', 0), ('old-key', 'sending', 0)" });
  await ensureDeliveryLedgerSchema(db);
  await ensureDeliveryLedgerSchema(db);
  assert.equal(await claimDelivery(db, 'sent-key', 'new', CLAIM_TTL_MS + 1), 'already-sent');
  assert.equal(await claimDelivery(db, 'old-key', 'new', CLAIM_TTL_MS + 1), 'claimed');
  await settleDelivery(db, 'old-key', 'new', true, CLAIM_TTL_MS + 2);
  assert.equal(await claimDelivery(db, 'old-key', 'other', CLAIM_TTL_MS + 3), 'already-sent');
});
