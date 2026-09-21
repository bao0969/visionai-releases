'use client';

/* eslint-disable @next/next/no-img-element -- Review evidence is a private data/blob URL; routing it through the Next image optimizer would upload it to the server. */

/**
 * The human end of the active-learning loop.
 *
 * Presentational, like the other panels lifted out of app/page.tsx: no hooks, no
 * fetching, no state. Everything arrives as a prop, which is what keeps the
 * dashboard shorter rather than merely differently arranged.
 *
 * It reuses the alert-history class names rather than introducing a parallel set
 * of styles, so a change to the card styling applies here too instead of leaving
 * a second look to drift.
 *
 * What it must never do is imply that a prediction is an answer. Each card says
 * which model predicted what, at what confidence, against which threshold, and
 * why the sample was selected — and the three buttons are the only thing on the
 * card that produces ground truth.
 */

import type { CandidateSample } from '../lib/ai-review/candidate';

/** Vietnamese for each selection reason. The keys are the stored values, so a
 * reason added to the selector without a label here shows its raw value rather
 * than disappearing from the card. */
const REASON_LABELS: Readonly<Record<string, string>> = Object.freeze({
  near_threshold: 'Sát ngưỡng quyết định',
  model_disagreement: 'Các mô hình không thống nhất',
  transient_object: 'Vật thể xuất hiện chớp nhoáng',
  abnormal_posture: 'Tư thế bất thường',
  user_false_alarm: 'Người dùng đã báo sai',
  low_confidence: 'Độ tin cậy thấp',
  repeated_false_positive: 'Lặp lại báo sai',
  small_object: 'Vật thể nhỏ/ở xa',
  occluded_object: 'Vật thể bị che khuất',
  poor_lighting: 'Ánh sáng kém',
});

const STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  pending: 'Chờ duyệt',
  accepted: 'Đã xác nhận đúng',
  rejected: 'Đã xác nhận sai',
  ignored: 'Đã bỏ qua',
});

export type AiReviewPanelProps = Readonly<{
  candidates: readonly CandidateSample[];
  counts: Readonly<Record<string, number>>;
  notice: string;
  /** Set while the collector is running, so the operator can tell an empty queue
   * apart from a collector that is not collecting. */
  collectorState: string;
  busyId: string | null;
  /** The label typed into the correction box, lifted so the parent owns the one
   * piece of state this panel needs. Keyed by candidate id. */
  correctedLabels: Readonly<Record<string, string>>;
  onCorrectedLabelChange: (id: string, value: string) => void;
  onReview: (id: string, status: 'accepted' | 'rejected' | 'ignored') => void;
  onRefresh: () => void;
  onExport: () => void;
}>;

export default function AiReviewPanel({
  candidates,
  counts,
  notice,
  collectorState,
  busyId,
  correctedLabels,
  onCorrectedLabelChange,
  onReview,
  onRefresh,
  onExport,
}: AiReviewPanelProps) {
  const reviewed = (counts.accepted ?? 0) + (counts.rejected ?? 0);

  return (
    <section className="history-card">
      <div className="history-heading">
        <div>
          <p className="eyebrow">THỬ NGHIỆM · KHÔNG DÙNG CHO SẢN XUẤT</p>
          <h2>Duyệt dữ liệu AI</h2>
        </div>
        <div className="history-heading-actions">
          <button type="button" onClick={onRefresh}>Tải lại</button>
          {reviewed > 0 && <button type="button" onClick={onExport}>Xuất dữ liệu đã duyệt</button>}
        </div>
      </div>

      <p className="ai-review-summary">
        {`Chờ duyệt ${counts.pending ?? 0} · Đúng ${counts.accepted ?? 0} · Sai ${counts.rejected ?? 0}`}
        {` · Bỏ qua ${counts.ignored ?? 0} · Bộ thu thập: ${collectorState}`}
      </p>
      {/* Stated on the panel itself, not only in a document nobody opens next to
          the screen where the decision is made. */}
      <p className="ai-review-summary">
        Nhãn dưới đây là dự đoán của mô hình, không phải nhãn đúng. Chỉ đánh giá của con người mới
        tạo ra nhãn đúng, và chỉ mẫu đã được đánh giá mới được xuất ra.
      </p>

      {candidates.length ? (
        <div className="history-list">
          {candidates.map((candidate) => {
            const busy = busyId === candidate.id;
            const percent = Math.round(candidate.prediction.confidence * 100);
            const thresholdPercent = Math.round(candidate.prediction.threshold * 100);
            return (
              <article key={candidate.id} className="ai-review-item">
                {candidate.evidence.thumbnail ? (
                  <img
                    className="history-thumb"
                    src={candidate.evidence.thumbnail}
                    alt={`Bằng chứng: ${candidate.prediction.label}`}
                  />
                ) : (
                  <span className="history-symbol">?</span>
                )}
                <div>
                  <strong>{`${candidate.prediction.label} · ${percent}% (ngưỡng ${thresholdPercent}%)`}</strong>
                  <time>
                    {`${candidate.source.cameraId} · ${new Date(candidate.source.capturedAt).toLocaleString('vi-VN')}`}
                  </time>
                  <small className="ai-review-meta">
                    {`Mô hình ${candidate.prediction.model} @ ${candidate.prediction.modelVersion}`}
                  </small>
                  <small className="ai-review-meta">
                    {`Lý do chọn: ${candidate.hardExampleReasons.map((reason) => REASON_LABELS[reason] ?? reason).join(', ') || '—'}`}
                  </small>
                  <small className="ai-review-meta">
                    {`Trạng thái: ${STATUS_LABELS[candidate.review.status] ?? candidate.review.status}`}
                    {candidate.review.correctedLabel ? ` · nhãn sửa: ${candidate.review.correctedLabel}` : ''}
                  </small>

                  {candidate.review.status === 'pending' && (
                    <>
                      <div className="feedback-verdicts">
                        <button type="button" disabled={busy} onClick={() => onReview(candidate.id, 'accepted')}>Đúng</button>
                        <button type="button" disabled={busy} onClick={() => onReview(candidate.id, 'rejected')}>Sai</button>
                        <button type="button" disabled={busy} onClick={() => onReview(candidate.id, 'ignored')}>Bỏ qua</button>
                      </div>
                      <input
                        className="ai-review-corrected"
                        type="text"
                        value={correctedLabels[candidate.id] ?? ''}
                        placeholder="Nhãn đúng (chỉ dùng khi bấm Sai)"
                        onChange={(changeEvent) => onCorrectedLabelChange(candidate.id, changeEvent.target.value)}
                      />
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="empty-history">
          {notice || 'Chưa có mẫu nào được thu thập trên bản triển khai này.'}
        </div>
      )}
    </section>
  );
}
