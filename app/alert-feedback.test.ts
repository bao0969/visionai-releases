import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReviewedDatasetJsonl, updateAlertFeedback, type FeedbackAlert } from './alert-feedback.ts';

function alert(overrides: Partial<FeedbackAlert> = {}): FeedbackAlert {
  return {
    id: 'event-1', label: 'Dao', time: '27/08/2026 15:00:00', level: 'danger',
    occurredAt: '2026-08-27T08:00:00.000Z', cameraId: 'imou', image: 'data:image/jpeg;base64,abc',
    ...overrides,
  };
}

test('feedback update giữ toàn bộ alert cũ và ghi verdict/reasons', () => {
  const result = updateAlertFeedback(alert(), 'wrong', ['false_positive', 'weapon_wrong']);
  assert.equal(result.id, 'event-1');
  assert.deepEqual(result.feedback, { verdict: 'wrong', reasons: ['false_positive', 'weapon_wrong'] });
});

test('export chỉ chứa alert correct/wrong và loại unsure/chưa review', () => {
  const reviewed = updateAlertFeedback(alert(), 'wrong', ['weapon_wrong']);
  const correct = updateAlertFeedback(alert({ id: 'event-2' }), 'correct', []);
  const unsure = updateAlertFeedback(alert({ id: 'event-3' }), 'unsure', []);
  const lines = buildReviewedDatasetJsonl([reviewed, correct, unsure, alert({ id: 'event-4' })]).trim().split('\n');
  assert.equal(lines.length, 2);
  const records = lines.map((line) => JSON.parse(line));
  assert.deepEqual(records.map((record) => record.eventId), ['event-1', 'event-2']);
  assert.equal(records[0].hardExample, true);
  assert.deepEqual(records[0].hardExampleReasons, ['user_false_alarm']);
  assert.equal(records[1].hardExample, false);
});

test('wrong bắt buộc có ít nhất một lý do', () => {
  assert.throws(() => updateAlertFeedback(alert(), 'wrong', []), /lý do/);
});
