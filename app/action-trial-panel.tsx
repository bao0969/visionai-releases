'use client';

import type { ActionTrialSnapshot } from './action-shadow-client';
import { ACTION_MIN_SAMPLES, ACTION_WINDOW_S } from '../lib/ai/action-features';

type Props = Readonly<{
  enabled: boolean;
  running: boolean;
  loading: boolean;
  stalled: boolean;
  snapshot: ActionTrialSnapshot | null;
  onEnabledChange: (enabled: boolean) => void;
  nameForTrack?: (trackId: number) => string | undefined;
  fallPreview: boolean;
  onFallPreviewChange: (enabled: boolean) => void;
  fallNotifications?: boolean;
  onFallNotificationsChange?: (enabled: boolean) => void;
}>;

const LABELS = { fighting: 'Đánh nhau', falling: 'Té ngã', running: 'Chạy' } as const;

export default function ActionTrialPanel({ enabled, running, loading, stalled, snapshot, onEnabledChange,
  nameForTrack, fallPreview, onFallPreviewChange, fallNotifications, onFallNotificationsChange }: Props) {
  const live = enabled && running && !stalled && snapshot?.status === 'ready';
  const scores = live ? snapshot.scores : [];
  const falls = live ? snapshot.fallConfirmations : [];
  const targets = snapshot?.summary?.targets ?? ['falling', 'running'] as const;
  const trackLabel = (id: number) => nameForTrack?.(id) ?? `người #${id}`;
  const detections = [
    ...falls.map((fall) => `${LABELS.falling} · ${trackLabel(fall.trackId)}`),
    ...scores.flatMap((score) => score.detected.filter((kind) => kind !== 'falling')
      .map((kind) => `${LABELS[kind]} · ${trackLabel(score.trackId)}`)),
  ];
  const medianGap = snapshot?.summary?.medianRunGapS ?? 0;
  const tooSlow = medianGap > ACTION_WINDOW_S / (ACTION_MIN_SAMPLES - 1);
  const status = !enabled ? 'Đã tắt nhận diện hành động thử nghiệm'
    : !running ? 'Bật camera để thử nhận diện té ngã và chạy'
      : stalled ? 'Tạm dừng · camera chưa có khung hình mới'
        : snapshot?.status === 'failed' ? `Không chạy được: ${snapshot.error}`
          : snapshot?.status !== 'ready' ? 'Đang tải model hành động…'
            : detections.length ? `Nghi ${detections.join(' / ').toLocaleLowerCase('vi')}`
              : !scores.length ? snapshot.summary?.posesSeen
                ? tooSlow ? 'Khung xương cập nhật quá chậm để chấm đều' : 'Đã lấy được khung xương · đang chờ đủ chuỗi chuyển động'
                : 'Chưa lấy được khung xương · cần thấy rõ toàn thân, đủ sáng'
                : scores.some((score) => score.pending.length)
                  ? 'Đang xác minh chuyển động qua nhiều lần chấm'
                  : 'Đã chấm chuyển động · chưa đủ bằng chứng té ngã/chạy';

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
      {live && snapshot.summary && <p className="action-trial-note">Đã lấy {snapshot.summary.posesSeen} khung xương · {snapshot.summary.windowsScored} lần chấm hành động. Khi phát hiện, nhãn hiện ngay trên khung người.</p>}
      {live && medianGap > 0.9 && <p className="action-trial-note">Khoảng cách điển hình giữa hai lần lấy khung xương là {medianGap.toFixed(2)} giây. Để chấm hành động, cần ít nhất {ACTION_MIN_SAMPLES} mẫu của cùng một người trong {ACTION_WINDOW_S} giây.</p>}
      <dl className="action-trial-scores">
        {targets.map((kind) => {
          const best = scores.reduce<(typeof scores)[number] | null>((current, score) => !current
            || score.probabilities[kind] > current.probabilities[kind] ? score : current, null);
          return (
          <div key={kind}>
            <dt>{LABELS[kind]}</dt>
            <dd>{scores.length ? `${Math.round(Math.max(...scores.map((score) => score.probabilities[kind])) * 100)}% điểm mô hình` : 'Chưa có kết quả mới'}
              <small>{snapshot?.summary?.events[kind] ?? 0} lần trong lượt chạy</small>
              {best?.checks[kind] && <small>{best.checks[kind]}</small>}
            </dd>
          </div>
        ); })}
      </dl>
      {snapshot?.summary && snapshot.summary.recent.length > 0 && (
        <ul className="action-trial-recent" aria-label="Các lần phát hiện thử gần nhất">
          {snapshot.summary.recent.slice(-3).reverse().map((event) => (
            <li key={`${event.kind}-${event.startedAt}`}>{LABELS[event.kind]} · {event.trackIds.map(trackLabel).join(', ')} · {new Date(event.startedAt).toLocaleTimeString('vi-VN')}</li>
          ))}
        </ul>
      )}
      <label className="face-checkbox">
        <input id="fall-trial-preview" type="checkbox" checked={fallPreview} disabled={!enabled || running || loading}
          onChange={(event) => onFallPreviewChange(event.target.checked)} />
        Thử té ngã nhạy hơn (chỉ hiển thị)
      </label>
      {fallPreview && <p className="action-trial-note">Chế độ nhạy hơn có thể báo nhầm nhiều hơn. Kết quả chỉ hiện trong bảng và trên camera, phần gửi cảnh báo té ngã và gọi điện được khóa.</p>}
      {onFallNotificationsChange && (
        <label className="face-checkbox">
          <input id="fall-trial-notifications" type="checkbox" checked={!fallPreview && Boolean(fallNotifications)} disabled={!enabled || fallPreview}
            onChange={(event) => onFallNotificationsChange(event.target.checked)} />
          Gửi cảnh báo khi nghi té ngã (thử nghiệm)
        </label>
      )}
      <p className="action-trial-note">Có thể nhầm khi nằm xuống giường và bỏ sót khi bị khuất. Kết quả chạy chỉ hiện trên màn hình.</p>
    </section>
  );
}
