import { FEEDBACK_REASONS, type FeedbackReason, type FeedbackVerdict } from '../lib/ai-review/types.ts';

export type FeedbackAlert = Readonly<{
  id: string;
  label: string;
  time: string;
  level: 'warning' | 'danger';
  image?: string;
  occurredAt?: string;
  cameraId?: string;
  feedback?: Readonly<{ verdict: FeedbackVerdict; reasons: readonly FeedbackReason[] }>;
}>;

export function updateAlertFeedback(
  alert: FeedbackAlert,
  verdict: FeedbackVerdict,
  reasons: readonly FeedbackReason[],
): FeedbackAlert {
  if (verdict === 'wrong' && reasons.length === 0) throw new TypeError('Phản hồi sai cần ít nhất một lý do.');
  if (reasons.some((reason) => !FEEDBACK_REASONS.includes(reason))) throw new TypeError('Lý do phản hồi không hợp lệ.');
  return { ...alert, feedback: { verdict, reasons: [...new Set(reasons)] } };
}

/** Operator feedback on an *alert*, which is not the same thing as a label on an
 * object or a frame.
 *
 * Every row used to carry `verified: true`, so "the operator said this alert was
 * wrong" arrived downstream looking identical to "a human checked the boxes in
 * this frame". That is how a rejected detection gets re-imported as confirmed
 * training data. Rows are now explicitly scoped as event feedback with no
 * ground truth attached; turning one into training data requires going through
 * `partitionReviewSamples` in lib/ai-review/export.ts, which refuses to invent
 * a label it was not given. */
export function buildReviewedDatasetJsonl(alerts: readonly FeedbackAlert[]) {
  const reviewed = alerts.filter((alert) => alert.feedback && alert.feedback.verdict !== 'unsure');
  const lines = reviewed.map((alert) => {
    const hardExampleReasons = alert.feedback?.verdict === 'wrong' ? ['user_false_alarm'] : [];
    return JSON.stringify({
      schemaVersion: 2,
      // What this record is a statement about. Consumers must not read an
      // event-scoped row as an object/frame annotation.
      scope: 'event_feedback',
      eventId: alert.id,
      cameraId: alert.cameraId || 'unknown',
      observedAt: alert.occurredAt || null,
      prediction: { label: alert.label, level: alert.level },
      feedback: alert.feedback,
      eventVerdict: alert.feedback?.verdict ?? null,
      // No bbox/label was reviewed here, so there is no ground truth to report.
      groundTruth: null,
      hardExample: hardExampleReasons.length > 0,
      hardExampleReasons,
      evidenceImage: alert.image || null,
      verified: false,
      source: 'visionai-alert-feedback',
    });
  });
  return lines.join('\n') + (lines.length ? '\n' : '');
}
