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
 * No state. The backdrop closes, the body stops the click from reaching it.
 * The one effect is keyboard handling for a modal: focus moves to "Đóng" when it
 * opens, Escape closes it, and focus returns to the alert that opened it. It
 * runs once per opening, not per render: reviewing an alert re-renders this
 * with the updated record, and that must not yank focus back to "Đóng".
 */

import { useEffect, useRef } from 'react';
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
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return (
    <div className="evidence-lightbox" role="dialog" aria-modal="true" aria-label={`Bằng chứng: ${alert.label}`} onClick={onClose}>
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
        <button ref={closeRef} type="button" onClick={onClose}>Đóng</button>
      </div>
    </div>
  );
}
