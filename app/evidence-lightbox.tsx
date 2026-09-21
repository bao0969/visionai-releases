'use client';

/* eslint-disable @next/next/no-img-element -- Evidence is a private data/blob URL; routing it through the Next image optimizer would upload it to the server. */

/**
 * The evidence lightbox, where an operator says whether a detection was right.
 *
 * Lifted out of app/page.tsx unchanged. The reason list is the same tuple in the
 * same order, because the first element of each pair is a `FeedbackReason` that
 * is persisted and later exported as training data — these are stored values,
 * not labels, and reordering or renaming one silently rewrites history.
 *
 * Presentational: no hooks, no state. The backdrop closes, the body stops the
 * click from reaching it, exactly as before.
 */

import type { FeedbackReason, FeedbackVerdict } from '../lib/ai-review/types';
import type { AlertRecord } from './alert-record';

const FEEDBACK_REASON_LABELS: ReadonlyArray<readonly [FeedbackReason, string]> = [
  ['wrong_class', 'Sai lớp'], ['false_positive', 'Báo động giả'],
  ['missed_person_association', 'Ghép sai người'], ['posture_wrong', 'Sai tư thế'],
  ['phone_wrong', 'Sai điện thoại'], ['weapon_wrong', 'Sai vũ khí'],
  ['behavior_wrong', 'Sai hành vi'], ['occlusion', 'Bị che khuất'],
  ['bad_image', 'Ảnh xấu'], ['other', 'Khác'],
] as const;

export type EvidenceLightboxProps = Readonly<{
  alert: AlertRecord;
  onClose: () => void;
  onReview: (item: AlertRecord, verdict: FeedbackVerdict, reasons?: FeedbackReason[]) => void;
}>;

export default function EvidenceLightbox({ alert, onClose, onReview }: EvidenceLightboxProps) {
  return (
    <div className="evidence-lightbox" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="evidence-lightbox-body" onClick={(event) => event.stopPropagation()}>
        <img src={alert.image} alt={`Bằng chứng: ${alert.label}`} />
        <div className="evidence-lightbox-caption">
          <strong>{alert.label}</strong>
          <time>{alert.time}</time>
        </div>
        <div className="evidence-feedback" aria-label="Đánh giá kết quả nhận diện">
          <p>Kết quả này có đúng không? Mẫu chưa duyệt hoặc “Không chắc” sẽ không được xuất vào dữ liệu training.</p>
          <div className="feedback-verdicts">
            <button type="button" className={alert.feedback?.verdict === 'correct' ? 'selected' : ''} onClick={() => onReview(alert, 'correct')}>✓ Đúng</button>
            <button type="button" className={alert.feedback?.verdict === 'unsure' ? 'selected' : ''} onClick={() => onReview(alert, 'unsure')}>? Không chắc</button>
          </div>
          <strong>Nếu sai, chọn lý do:</strong>
          <div className="feedback-reasons">
            {FEEDBACK_REASON_LABELS.map(([reason, label]) => (
              <button
                key={reason}
                type="button"
                className={alert.feedback?.reasons.includes(reason) ? 'selected' : ''}
                onClick={() => onReview(alert, 'wrong', [reason])}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <button type="button" onClick={onClose}>Đóng</button>
      </div>
    </div>
  );
}
