'use client';

/**
 * Production against candidate, side by side.
 *
 * Presentational, like the other panels lifted out of app/page.tsx: no hooks, no
 * fetching, no state. The dashboard stays shorter rather than merely differently
 * arranged.
 *
 * The thing this panel must never do is make a candidate look deployed. Every
 * card says which model is in production, what the candidate scored *against*
 * it, and on what data — because a metric shown without its baseline and its
 * domain is how a stock-photo benchmark becomes a CCTV claim in someone's head.
 * `Approve` is present and is labelled for what it does: it records a decision,
 * and promotion remains a separate manual step outside this application.
 */

import type { ModelCandidate, TrainingJob } from '../lib/ai-review/candidate-registry';

const CANDIDATE_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  trained: 'Đã huấn luyện · chưa đo',
  benchmark_failed: 'Không đạt benchmark',
  benchmark_passed: 'Đạt benchmark',
  shadow: 'Đang chạy shadow',
  approved: 'Đã phê duyệt · CHƯA lên production',
  rejected: 'Đã từ chối',
  promoted: 'Đã thăng cấp',
});

const JOB_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  queued: 'Đang chờ',
  running: 'Đang chạy',
  succeeded: 'Thành công',
  failed: 'Thất bại',
  cancelled: 'Đã hủy',
});

/** The shape the panel reads out of a candidate's free-form metrics blob. Every
 * field optional: a missing metric is rendered as "chưa đo", never as zero. */
type DisplayMetrics = {
  precision?: number;
  recall?: number;
  f1?: number;
  falsePositives?: number;
  latencyMs?: number;
  byCamera?: Record<string, { f1?: number }>;
};

function percent(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'chưa đo';
}

function count(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : 'chưa đo';
}

export type ModelLabPanelProps = Readonly<{
  jobs: readonly TrainingJob[];
  candidates: readonly ModelCandidate[];
  /** Metrics for whatever is in production, so a candidate is never shown
   * without the baseline it must beat. */
  productionMetrics: Readonly<Record<string, DisplayMetrics>>;
  trainTrigger: Readonly<{ start: boolean; reason: string }> | null;
  notice: string;
  busyId: string | null;
  onAction: (candidateId: string, action: 'benchmark_passed' | 'benchmark_failed' | 'shadow' | 'approve' | 'reject') => void;
  onRefresh: () => void;
}>;

export default function ModelLabPanel({
  jobs,
  candidates,
  productionMetrics,
  trainTrigger,
  notice,
  busyId,
  onAction,
  onRefresh,
}: ModelLabPanelProps) {
  return (
    <section className="history-card">
      <div className="history-heading">
        <div>
          <p className="eyebrow">THỬ NGHIỆM · KHÔNG TỰ ĐỘNG LÊN PRODUCTION</p>
          <h2>Phòng thí nghiệm mô hình</h2>
        </div>
        <div className="history-heading-actions">
          <button type="button" onClick={onRefresh}>Tải lại</button>
        </div>
      </div>

      <p className="ai-review-summary">
        Mô hình production không thay đổi ở màn hình này. Phê duyệt chỉ ghi lại một quyết định;
        việc đưa trọng số lên production là bước thủ công riêng, nằm ngoài ứng dụng web.
      </p>
      {trainTrigger && (
        <p className="ai-review-summary">
          {`Huấn luyện tự động: ${trainTrigger.start ? 'đủ điều kiện' : 'chưa chạy'} — ${trainTrigger.reason}`}
        </p>
      )}
      {notice && <p className="ai-review-summary">{notice}</p>}

      {candidates.length ? (
        <div className="model-lab-list">
          {candidates.map((candidate) => {
            const metrics = (candidate.metrics ?? null) as DisplayMetrics | null;
            const production = productionMetrics[candidate.modelKey];
            const busy = busyId === candidate.candidateId;
            return (
              <article key={candidate.candidateId} className="model-lab-item">
                <header>
                  <strong>{candidate.candidateId}</strong>
                  <span className="ai-review-meta">
                    {`${CANDIDATE_STATUS_LABELS[candidate.status] ?? candidate.status}`}
                  </span>
                </header>
                <small className="ai-review-meta">
                  {`Production: ${candidate.productionVersion} · Dataset: ${candidate.datasetVersion} · Job: ${candidate.trainingJobId}`}
                </small>
                <small className="ai-review-meta">
                  {`Artifact: ${candidate.artifact.path} · ${candidate.artifact.sha256.slice(0, 12)}… · ${candidate.artifact.bytes} B`}
                </small>

                {/* The baseline always travels with the candidate. A number on
                    its own says nothing about whether this is an improvement. */}
                <table className="model-lab-metrics">
                  <thead>
                    <tr><th>Chỉ số</th><th>Production</th><th>Ứng viên</th></tr>
                  </thead>
                  <tbody>
                    <tr><td>Precision</td><td>{percent(production?.precision)}</td><td>{percent(metrics?.precision)}</td></tr>
                    <tr><td>Recall</td><td>{percent(production?.recall)}</td><td>{percent(metrics?.recall)}</td></tr>
                    <tr><td>F1</td><td>{percent(production?.f1)}</td><td>{percent(metrics?.f1)}</td></tr>
                    <tr><td>Báo động giả</td><td>{count(production?.falsePositives)}</td><td>{count(metrics?.falsePositives)}</td></tr>
                    <tr><td>Độ trễ</td><td>{count(production?.latencyMs)}</td><td>{count(metrics?.latencyMs)}</td></tr>
                  </tbody>
                </table>

                {/* Per camera, because a better average can hide a camera that
                    got much worse. */}
                {metrics?.byCamera && Object.keys(metrics.byCamera).length > 0 && (
                  <small className="ai-review-meta">
                    {`F1 theo camera — ${Object.entries(metrics.byCamera)
                      .map(([camera, value]) => `${camera}: ${percent(value?.f1)}`)
                      .join(' · ')}`}
                  </small>
                )}

                {candidate.metrics === null && (
                  <small className="ai-review-meta">Chưa có kết quả benchmark cho ứng viên này.</small>
                )}
                {candidate.approvedBy && (
                  <small className="ai-review-meta">{`Phê duyệt bởi ${candidate.approvedBy} · vẫn chưa lên production`}</small>
                )}

                <div className="feedback-verdicts">
                  <button type="button" disabled={busy} onClick={() => onAction(candidate.candidateId, 'benchmark_passed')}>Đạt benchmark</button>
                  <button type="button" disabled={busy} onClick={() => onAction(candidate.candidateId, 'benchmark_failed')}>Không đạt</button>
                  <button type="button" disabled={busy} onClick={() => onAction(candidate.candidateId, 'shadow')}>Chạy shadow</button>
                  <button type="button" disabled={busy} onClick={() => onAction(candidate.candidateId, 'approve')}>Phê duyệt (không lên production)</button>
                  <button type="button" disabled={busy} onClick={() => onAction(candidate.candidateId, 'reject')}>Từ chối</button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="empty-history">Chưa có ứng viên mô hình nào.</div>
      )}

      {jobs.length > 0 && (
        <>
          <p className="eyebrow" style={{ marginTop: 20 }}>PHIÊN HUẤN LUYỆN GẦN ĐÂY</p>
          <div className="model-lab-list">
            {jobs.slice(0, 5).map((job) => (
              <article key={job.id} className="model-lab-item">
                <header>
                  <strong>{job.id}</strong>
                  <span className="ai-review-meta">{JOB_STATUS_LABELS[job.status] ?? job.status}</span>
                </header>
                <small className="ai-review-meta">
                  {`${job.modelKey} · ${job.modelFamily} · dataset ${job.datasetVersion}`}
                </small>
                <small className="ai-review-meta">
                  {`seed ${job.hyperparameters.seed} · ${job.hyperparameters.epochs} epoch · lr ${job.hyperparameters.learningRate} · ${job.hardware}`}
                </small>
                {job.failureReason && <small className="ai-review-meta">{`Lỗi: ${job.failureReason}`}</small>}
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
