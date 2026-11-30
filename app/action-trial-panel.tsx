'use client';

import type { ActionTrialSnapshot } from './action-shadow-client';
import { ACTION_MIN_SAMPLES, ACTION_WINDOW_S } from '../lib/ai/action-features';
import type { FastDropView } from '../lib/ai/fast-drop-check';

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
  /** Fall-only v2 candidate model, display only. */
  fallModelV2?: boolean;
  onFallModelV2Change?: (enabled: boolean) => void;
  fallNotifications?: boolean;
  onFallNotificationsChange?: (enabled: boolean) => void;
  /** Box-motion hint, display only (lib/ai/fast-drop-check.ts). */
  fastDrop?: FastDropView;
}>;

const LABELS = { fighting: 'Đánh nhau', falling: 'Té ngã', running: 'Chạy' } as const;

export default function ActionTrialPanel({ enabled, running, loading, stalled, snapshot, onEnabledChange,
  nameForTrack, fallPreview, onFallPreviewChange, fallModelV2 = false, onFallModelV2Change, fallNotifications, onFallNotificationsChange, fastDrop }: Props) {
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

  const fastDropText = !running || stalled || !fastDrop ? null
    : fastDrop.recent.length ? `Nghi ngã nhanh theo khung người, cần kiểm tra · ${fastDrop.recent.slice().reverse()
      .map((hint) => `${trackLabel(hint.trackId)} lúc ${new Date(hint.at).toLocaleTimeString('vi-VN')}`).join(' · ')}`
      : fastDrop.status === 'too_slow' ? 'Kiểm tra ngã nhanh theo khung người đang tạm dừng: khung hình cập nhật chậm hơn khoảng 5 lần mỗi giây.'
        : fastDrop.status === 'checking' ? 'Đang kiểm tra ngã nhanh theo khung người. Chỉ hiển thị, không gửi cảnh báo.'
          : null;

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
      {fastDropText && <p className={`action-trial-note${fastDrop?.recent.length ? ' action-trial-fast-drop' : ''}`} role="status">{fastDropText}</p>}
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
      {onFallModelV2Change && (
        <label className="face-checkbox">
          <input id="fall-trial-model-v2" type="checkbox" checked={fallModelV2} disabled={!enabled || running || loading}
            onChange={(event) => onFallModelV2Change(event.target.checked)} />
          Model ngã v2 (thử nghiệm, chỉ hiển thị)
        </label>
      )}
      {fallModelV2 && <p className="action-trial-note">Model v2 chỉ nhận diện té ngã, không chấm chạy. Trên tập kiểm định công khai, model bắt kịp 32/44 ca ngã trong 3 giây và báo nhầm 4/320 clip. Kết quả chỉ hiện trong bảng và trên camera, phần gửi cảnh báo té ngã và gọi điện được khóa.</p>}
      {onFallNotificationsChange && (
        <label className="face-checkbox">
          <input id="fall-trial-notifications" type="checkbox" checked={!fallPreview && !fallModelV2 && Boolean(fallNotifications)} disabled={!enabled || fallPreview || fallModelV2}
            onChange={(event) => onFallNotificationsChange(event.target.checked)} />
          Gửi cảnh báo khi nghi té ngã (thử nghiệm)
        </label>
      )}
      <p className="action-trial-note">Có thể nhầm khi nằm xuống giường và bỏ sót khi bị khuất. Kết quả chạy chỉ hiện trên màn hình.</p>
    </section>
  );
}
