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

// --- Regression: feedback on an event is not ground truth about the frame ---
// Every exported row carried `verified: true`, so a row whose only content was
// "operator says this alert was wrong" looked, downstream, exactly like a row
// with a human-checked object label. That is how a false-positive review ends
// up re-entering training as a confirmed positive.

test('không tự gắn verified cho phản hồi chưa có ground truth về vật thể', () => {
  const rejected = updateAlertFeedback(alert(), 'wrong', ['false_positive']);
  const [record] = buildReviewedDatasetJsonl([rejected]).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(record.verified, false, 'phản hồi sự kiện chưa phải ground truth đã kiểm tra');
  assert.equal(record.scope, 'event_feedback');
  assert.equal(record.groundTruth, null, 'không có nhãn vật thể/khung hình nào được xác nhận');
});

test('phân biệt phản hồi về sự kiện với ground truth về vật thể', () => {
  const confirmed = updateAlertFeedback(alert({ id: 'event-ok' }), 'correct', []);
  const [record] = buildReviewedDatasetJsonl([confirmed]).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(record.scope, 'event_feedback');
  assert.equal(record.eventVerdict, 'correct');
  // "The alert was right" is a statement about the alert, not a bbox label.
  assert.equal(record.groundTruth, null);
  assert.equal(record.verified, false);
});
