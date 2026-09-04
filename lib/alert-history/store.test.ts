import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALERT_HISTORY_IMAGE_LIMIT,
  ALERT_HISTORY_LIMIT,
  clearAlerts,
  closeAlertHistoryStoreForTests,
  insertAlert,
  listAlerts,
  updateAlertFeedback,
} from './store.ts';

function withStore(run: () => void) {
  process.env.VISIONAI_ALERT_HISTORY_DB = ':memory:';
  closeAlertHistoryStoreForTests();
  try { run(); }
  finally {
    closeAlertHistoryStoreForTests();
    delete process.env.VISIONAI_ALERT_HISTORY_DB;
  }
}

function alert(index: number) {
  return {
    id: `alert-${index}`,
    label: `Cảnh báo ${index}`,
    level: index % 2 ? 'warning' as const : 'danger' as const,
    time: `time-${index}`,
    occurredAt: new Date(Date.UTC(2026, 7, 27, 8, 0, index)).toISOString(),
    cameraId: `camera-${index % 2}`,
    image: `data:image/jpeg;base64,${index}`,
    createdAt: new Date(Date.UTC(2026, 7, 27, 8, 0, index)).toISOString(),
  };
}

test('inserts and lists alerts newest first', () => withStore(() => {
  assert.equal(insertAlert(alert(1))?.id, 'alert-1');
  insertAlert(alert(2));
  assert.deepEqual(listAlerts().map((item) => item.id), ['alert-2', 'alert-1']);
}));

test('updates persisted feedback and clears history', () => withStore(() => {
  insertAlert(alert(1));
  const updated = updateAlertFeedback('alert-1', 'wrong', ['false_positive', 'weapon_wrong']);
  assert.deepEqual(updated?.feedback, { verdict: 'wrong', reasons: ['false_positive', 'weapon_wrong'] });
  assert.deepEqual(listAlerts()[0].feedback, updated?.feedback);
  assert.equal(clearAlerts(), true);
  assert.deepEqual(listAlerts(), []);
}));

test('caps records and keeps images only on the newest alerts', () => withStore(() => {
  for (let index = 0; index < ALERT_HISTORY_LIMIT + 5; index += 1) insertAlert(alert(index));
  const stored = listAlerts(ALERT_HISTORY_LIMIT);
  assert.equal(stored.length, ALERT_HISTORY_LIMIT);
  assert.equal(stored[0].id, `alert-${ALERT_HISTORY_LIMIT + 4}`);
  assert.equal(stored.at(-1)?.id, 'alert-5');
  assert.equal(stored.filter((item) => item.image).length, ALERT_HISTORY_IMAGE_LIMIT);
  assert.ok(stored.slice(0, ALERT_HISTORY_IMAGE_LIMIT).every((item) => item.image));
  assert.ok(stored.slice(ALERT_HISTORY_IMAGE_LIMIT).every((item) => !item.image));
}));
