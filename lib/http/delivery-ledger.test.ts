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
  assert.equal(await claimDelivery(db, 'telegram:evt_1', 1000), 'claimed');
  assert.equal(await claimDelivery(db, 'telegram:evt_1', 1500), 'in-progress', 'a concurrent retry waits');
  await settleDelivery(db, 'telegram:evt_1', true, 2000);
  assert.equal(await claimDelivery(db, 'telegram:evt_1', 3000), 'already-sent');
});

test('concurrent claims: exactly one sender wins', async () => {
  const db = await memory();
  const outcomes = await Promise.all(Array.from({ length: 5 }, () => claimDelivery(db, 'telegram:evt_2', 1000)));
  assert.equal(outcomes.filter(o => o === 'claimed').length, 1);
});

test('a failed send releases the key, and a dead sender\'s claim expires', async () => {
  const db = await memory();
  await claimDelivery(db, 'telegram:evt_3', 1000);
  await settleDelivery(db, 'telegram:evt_3', false, 1200);
  assert.equal(await claimDelivery(db, 'telegram:evt_3', 1300), 'claimed', 'a retry may try again');
  assert.equal(await claimDelivery(db, 'telegram:evt_3', 1300 + CLAIM_TTL_MS + 1), 'claimed', 'the stuck claim was taken over');
});

test('the in-process fallback keeps the same rules', () => {
  const ledger = createInProcessDeliveryLedger();
  assert.equal(ledger.claim('k', 0), 'claimed');
  assert.equal(ledger.claim('k', 10), 'in-progress');
  ledger.settle('k', true, 20);
  assert.equal(ledger.claim('k', 30), 'already-sent');
});
