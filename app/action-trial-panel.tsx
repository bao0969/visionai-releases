'use client';

import type { ActionTrialSnapshot } from './action-shadow-client';

type Props = Readonly<{
  enabled: boolean;
  running: boolean;
  loading: boolean;
  stalled: boolean;
  snapshot: ActionTrialSnapshot | null;
  onEnabledChange: (enabled: boolean) => void;
}>;

const LABELS = { fighting: 'Đánh nhau', falling: 'Té ngã' } as const;

export default function ActionTrialPanel({ enabled, running, loading, stalled, snapshot, onEnabledChange }: Props) {
  const live = enabled && running && !stalled && snapshot?.status === 'ready';
  const scores = live ? snapshot.scores : [];
  const detections = scores.flatMap((score) => score.detected.map((kind) => `${LABELS[kind]} · người #${score.trackId}`));
  const status = !enabled ? 'Đã tắt nhận diện hành động thử nghiệm'
    : !running ? 'Bật camera để thử nhận diện đánh nhau và té ngã'
      : stalled ? 'Tạm dừng · camera chưa có khung hình mới'
        : snapshot?.status === 'failed' ? `Không chạy được: ${snapshot.error}`
          : snapshot?.status !== 'ready' ? 'Đang tải model hành động…'
            : !scores.length ? 'Đang chờ đủ khung xương · cần thấy rõ người trong vài giây'
              : detections.length ? `Nghi ${detections.join(' / ').toLocaleLowerCase('vi')}`
                : 'Đã chấm chuyển động · chưa vượt ngưỡng đánh nhau/té ngã';

  return (
    <section className={`action-trial${detections.length ? ' action-trial-detected' : ''}`} aria-labelledby="action-trial-heading">
      <div className="action-trial-heading">
        <h3 id="action-trial-heading">Thử nhận diện hành động</h3>
        <label>
          <input type="checkbox" checked={enabled} disabled={running || loading}
            onChange={(event) => onEnabledChange(event.target.checked)} />
          Bật thử
        </label>
      </div>
      <p className="action-trial-status" role="status">{status}</p>
      <dl className="action-trial-scores">
        {(['fighting', 'falling'] as const).map((kind) => (
          <div key={kind}>
            <dt>{LABELS[kind]}</dt>
            <dd>{scores.length ? `${Math.round(Math.max(...scores.map((score) => score.probabilities[kind])) * 100)}% điểm mô hình` : 'Chưa có kết quả mới'}
              <small>{snapshot?.summary?.events[kind] ?? 0} lần trong lượt chạy</small>
            </dd>
          </div>
        ))}
      </dl>
      {snapshot?.summary && snapshot.summary.recent.length > 0 && (
        <ul className="action-trial-recent" aria-label="Các lần phát hiện thử gần nhất">
          {snapshot.summary.recent.slice(-3).reverse().map((event) => (
            <li key={`${event.kind}-${event.startedAt}`}>{LABELS[event.kind]} · #{event.trackIds.join(', #')} · {new Date(event.startedAt).toLocaleTimeString('vi-VN')}</li>
          ))}
        </ul>
      )}
      <p className="action-trial-note">Kết quả thử nghiệm, có thể bỏ sót hoặc nhận nhầm. Chỉ hiển thị tại đây, chưa gửi cảnh báo tự động. Muốn đổi chế độ, dừng camera trước.</p>
    </section>
  );
}
