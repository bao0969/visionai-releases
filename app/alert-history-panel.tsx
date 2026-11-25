'use client';

/* eslint-disable @next/next/no-img-element -- Evidence is a private data/blob URL; routing it through the Next image optimizer would upload it to the server. */

/**
 * The recent-alerts list beside the video.
 *
 * Shows the first eight records. Two rules are easy to lose in a rewrite:
 *
 *   - the clip button calls `stopPropagation`, because the card itself opens
 *     the evidence image and the button inside it must not do both;
 *   - a card with evidence is a button for the keyboard too: Enter and Space
 *     open it, as a click does.
 *
 * The status line under each alert reports only what the record knows: whether
 * it reached the history server (`delivery`), the provider's send result for
 * this session, and the operator's review.
 *
 * Presentational: no hooks, no fetching, no state. Everything it needs arrives
 * as a prop, which is what makes the dashboard shorter rather than merely
 * differently arranged.
 */

import type { KeyboardEvent } from 'react';
import type { AlertRecord } from './alert-record';

export type AlertHistoryPanelProps = Readonly<{
  history: readonly AlertRecord[];
  /** Shown in place of the list when there is nothing to show, so a real reason
   * ("storage unavailable") is not replaced by the generic empty text. */
  historyNotice: string;
  onPreview: (item: AlertRecord) => void;
  onSaveClip: (item: AlertRecord) => void;
  onClearHistory: () => void;
  onExportReviewed: () => void;
}>;

const VERDICT_LABELS: Record<string, string> = {
  correct: 'Đã duyệt: đúng',
  wrong: 'Đã duyệt: báo nhầm',
  unsure: 'Đã duyệt: không chắc',
};

/** `undefined` delivery means the record was restored from the server. */
export function deliveryLabel(delivery: AlertRecord['delivery']): { text: string; failed: boolean } {
  if (!delivery || delivery.synced) return { text: 'Đã lưu máy chủ', failed: false };
  if (delivery.error) return { text: `Chưa lưu được · ${delivery.error}`, failed: true };
  return { text: 'Đang lưu', failed: false };
}

export default function AlertHistoryPanel({
  history,
  historyNotice,
  onPreview,
  onSaveClip,
  onClearHistory,
  onExportReviewed,
}: AlertHistoryPanelProps) {
  const hasReviewed = history.some((item) => item.feedback && item.feedback.verdict !== 'unsure');
  const openOnKey = (item: AlertRecord) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onPreview(item);
  };

  return (
    <section className="history-card" aria-labelledby="alert-history-heading">
      <div className="history-heading">
        <div>
          <h2 id="alert-history-heading">Cảnh báo gần đây</h2>
          <p className="history-sub">
            {process.env.NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL === '1'
              ? (history.length ? `${Math.min(history.length, 8)} mới nhất · lưu trên máy này` : 'Lưu trên máy này')
              : (history.length ? `${Math.min(history.length, 8)} mới nhất · lưu trên máy chủ VisionAI` : 'Lưu trên máy chủ VisionAI')}
          </p>
        </div>
        <div className="history-heading-actions">
          {hasReviewed && (
            <button type="button" onClick={onExportReviewed}>Xuất dữ liệu đã duyệt</button>
          )}
          {history.length > 0 && <button type="button" onClick={onClearHistory}>Xóa lịch sử</button>}
        </div>
      </div>
      {history.length ? (
        <ol className="history-list">
          {history.slice(0, 8).map((item) => {
            const delivery = deliveryLabel(item.delivery);
            return (
              <li
                key={item.id}
                className={`${item.level}${item.image ? ' has-evidence' : ''}`}
                onClick={item.image ? () => onPreview(item) : undefined}
                onKeyDown={item.image ? openOnKey(item) : undefined}
                role={item.image ? 'button' : undefined}
                tabIndex={item.image ? 0 : undefined}
                aria-label={item.image ? `${item.label}, ${item.time}. Mở ảnh bằng chứng` : undefined}
              >
                {item.image ? (
                  <img className="history-thumb" src={item.image} alt="" />
                ) : (
                  <span className="history-symbol" aria-hidden="true">{item.level === 'danger' ? '!' : '△'}</span>
                )}
                <div className="history-body">
                  <div className="history-title">
                    <span className={`history-level ${item.level}`}>{item.level === 'danger' ? 'Nguy hiểm' : 'Cảnh báo'}</span>
                    <time>{item.time}</time>
                  </div>
                  <strong>{item.label}</strong>
                  <small className={delivery.failed ? 'history-meta failed' : 'history-meta'}>
                    {delivery.text}
                    {item.feedback ? ` · ${VERDICT_LABELS[item.feedback.verdict] ?? 'Đã duyệt'}` : ''}
                  </small>
                  {item.notification && (
                    <small className={item.notification.sent || item.notification.queued ? 'history-meta' : 'history-meta failed'}>
                      {item.notification.sent ? 'Đã gửi thông báo' : item.notification.error ?? 'Chưa gửi được thông báo'}
                    </small>
                  )}
                  {item.clip && (
                    <button
                      type="button"
                      className="clip-save"
                      // The card itself opens the evidence image; this button is
                      // inside it and must not do both.
                      onClick={(clickEvent) => { clickEvent.stopPropagation(); onSaveClip(item); }}
                    >
                      Tải {Math.round((item.clip.endMs - item.clip.startMs) / 1000)} giây video
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="empty-history">
          <strong>{historyNotice ? 'Chưa đọc được lịch sử' : 'Chưa ghi nhận cảnh báo'}</strong>
          <p>{historyNotice || 'Khi camera chạy và một sự kiện được xác nhận qua nhiều khung hình, cảnh báo sẽ hiện ở đây kèm ảnh bằng chứng.'}</p>
        </div>
      )}
    </section>
  );
}
