'use client';

/* eslint-disable @next/next/no-img-element -- Evidence is a private data/blob URL; routing it through the Next image optimizer would upload it to the server. */

/**
 * The alert history list.
 *
 * Lifted out of app/page.tsx with its markup, class names and conditions
 * unchanged — including showing only the first eight records, and the
 * `stopPropagation` on the clip button, which exists because the card itself
 * opens the evidence image and the button inside it must not do both.
 *
 * Presentational: no hooks, no fetching, no state. Everything it needs arrives
 * as a prop, which is what makes the dashboard shorter rather than merely
 * differently arranged.
 */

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

export default function AlertHistoryPanel({
  history,
  historyNotice,
  onPreview,
  onSaveClip,
  onClearHistory,
  onExportReviewed,
}: AlertHistoryPanelProps) {
  const hasReviewed = history.some((item) => item.feedback && item.feedback.verdict !== 'unsure');

  return (
    <section className="history-card">
      <div className="history-heading">
        <div><p className="eyebrow">LƯU TRÊN TRÌNH DUYỆT NÀY</p><h2>Lịch sử cảnh báo</h2></div>
        <div className="history-heading-actions">
          {hasReviewed && (
            <button type="button" onClick={onExportReviewed}>Xuất dữ liệu đã duyệt</button>
          )}
          {history.length > 0 && <button type="button" onClick={onClearHistory}>Xóa lịch sử</button>}
        </div>
      </div>
      {history.length ? (
        <div className="history-list">
          {history.slice(0, 8).map((item) => (
            <article
              key={item.id}
              className={`${item.level}${item.image ? ' has-evidence' : ''}`}
              onClick={item.image ? () => onPreview(item) : undefined}
              role={item.image ? 'button' : undefined}
              tabIndex={item.image ? 0 : undefined}
            >
              {item.image ? (
                <img className="history-thumb" src={item.image} alt={`Bằng chứng: ${item.label}`} />
              ) : (
                <span className="history-symbol">{item.level === 'danger' ? '!' : '△'}</span>
              )}
              <div>
                <strong>{item.label}</strong>
                <time>{item.time}</time>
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
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-history">
          {historyNotice || 'Chưa có cảnh báo nào trên trình duyệt này.'}
        </div>
      )}
    </section>
  );
}
