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

export function buildReviewedDatasetJsonl(alerts: readonly FeedbackAlert[]) {
  return alerts
    .filter((alert) => alert.feedback && alert.feedback.verdict !== 'unsure')
    .map((alert) => {
      const hardExampleReasons = alert.feedback?.verdict === 'wrong' ? ['user_false_alarm'] : [];
      return JSON.stringify({
        schemaVersion: 1,
        eventId: alert.id,
        cameraId: alert.cameraId || 'unknown',
        observedAt: alert.occurredAt || null,
        prediction: { label: alert.label, level: alert.level },
        feedback: alert.feedback,
        hardExample: hardExampleReasons.length > 0,
        hardExampleReasons,
        evidenceImage: alert.image || null,
        verified: true,
        source: 'visionai-alert-feedback',
      });
    })
    .join('\n') + (alerts.some((alert) => alert.feedback && alert.feedback.verdict !== 'unsure') ? '\n' : '');
}
