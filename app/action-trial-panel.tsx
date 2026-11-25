'use client';

import type { ActionTrialSnapshot } from './action-shadow-client';

type Props = Readonly<{
  enabled: boolean;
  running: boolean;
  loading: boolean;
  stalled: boolean;
  snapshot: ActionTrialSnapshot | null;
  onEnabledChange: (enabled: boolean) => void;
  /** Send each trial fall as an alert (history, Telegram, Messenger). */
  fallAlerts?: boolean;
  onFallAlertsChange?: (enabled: boolean) => void;
  /** Name of a recognised person on this track, if any (known-person recognition). */
  nameOf?: (trackId: number) => string | null;
}>;

const LABELS = { fighting: 'Đánh nhau', falling: 'Té ngã', running: 'Chạy' } as const;

export default function ActionTrialPanel({ enabled, running, loading, stalled, snapshot, onEnabledChange, fallAlerts = false, onFallAlertsChange, nameOf }: Props) {
  const who = (trackId: number) => nameOf?.(trackId) ?? `người #${trackId}`;
  const live = enabled && running && !stalled && snapshot?.status === 'ready';
  const scores = live ? snapshot.scores : [];
  const targets = snapshot?.summary?.targets ?? ['falling', 'running'] as const;
  const detections = scores.flatMap((score) => score.detected.map((kind) => `${LABELS[kind]} · ${who(score.trackId)}`));
  const status = !enabled ? 'Đã tắt nhận diện hành động thử nghiệm'
    : !running ? 'Bật camera để thử nhận diện té ngã và chạy'
      : stalled ? 'Tạm dừng · camera chưa có khung hình mới'
        : snapshot?.status === 'failed' ? `Không chạy được: ${snapshot.error}`
          : snapshot?.status !== 'ready' ? 'Đang tải model hành động…'
            : !scores.length ? snapshot.summary?.posesSeen
              ? 'Đã lấy được khung xương · đang chờ đủ chuỗi chuyển động'
              : 'Chưa lấy được khung xương · cần thấy rõ toàn thân, đủ sáng'
              : detections.length ? `Nghi ${detections.join(' / ').toLocaleLowerCase('vi')}`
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
      {live && (snapshot.summary?.medianRunGapS ?? 0) > 0.9 && <p className="action-trial-note">Máy đang lấy khung xương chậm, có thể bỏ sót động tác nhanh.</p>}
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
            <li key={`${event.kind}-${event.startedAt}`}>{LABELS[event.kind]} · {event.trackIds.map(who).join(', ')} · {new Date(event.startedAt).toLocaleTimeString('vi-VN')}</li>
          ))}
        </ul>
      )}
      {onFallAlertsChange && (
        <label className="action-trial-alerts">
          <input type="checkbox" checked={fallAlerts} disabled={!enabled}
            onChange={(event) => onFallAlertsChange(event.target.checked)} />
          Gửi cảnh báo khi nghi té ngã (thử nghiệm): lưu lịch sử và gửi Telegram/Messenger kèm tên người nếu đã nhận diện.
          Có thể báo nhầm khi nằm xuống giường và vẫn bỏ sót nhiều cú ngã.
        </label>
      )}
      <p className="action-trial-note">Cần thấy rõ chuyển động và xác minh liên tiếp. Có thể bỏ sót khi người bị khuất hoặc máy chậm.
        {fallAlerts ? ' Té ngã đang được gửi thành cảnh báo thử nghiệm.' : ' Kết quả thử chỉ hiện trên hình và bảng này, chưa gửi cảnh báo tự động.'}</p>
    </section>
  );
}
