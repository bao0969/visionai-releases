'use client';

/**
 * The intrusion zone editor: one rectangle in percentages of the frame, plus
 * the switch that arms it.
 *
 * Lifted out of app/page.tsx unchanged. The parts that matter:
 *
 *   - the zone ships disabled, and nothing arms it but an operator: either
 *     this toggle, or a config they previously saved and the page restored
 *     from localStorage. No detection path turns it on by itself;
 *   - the draft is held as strings, not numbers, because a half-typed value
 *     such as "" or "1." must stay in the box instead of being coerced into a
 *     zone the tracker would act on. Validation happens on save, in the caller;
 *   - the caller owns persistence. This panel never touches localStorage and
 *     never applies a draft — pressing "Lưu vùng" only hands it back.
 *
 * Presentational: no hooks, no state, no fetching.
 */

import type { IntrusionZoneConfig } from './spatial-events';

/** The rectangle as typed, before it is parsed into a polygon. Strings on
 * purpose — see the note above. */
export type ZoneDraft = Readonly<{ left: string; top: string; width: string; height: string }>;

export type IntrusionZonePanelProps = Readonly<{
  zoneConfig: IntrusionZoneConfig;
  onToggleEnabled: () => void;
  zoneDraft: ZoneDraft;
  onZoneDraftChange: (draft: ZoneDraft) => void;
  /** Shown to the operator verbatim. Set when a save is rejected or a stored
   * config fails to parse, and cleared only by a save that succeeds — editing
   * the boxes does not clear it. */
  zoneError: string;
  onSave: () => void;
}>;

export default function IntrusionZonePanel({
  zoneConfig,
  onToggleEnabled,
  zoneDraft,
  onZoneDraftChange,
  zoneError,
  onSave,
}: IntrusionZonePanelProps) {
  return (
    <div className={`zone-panel ${zoneConfig.enabled ? 'zone-enabled' : ''}`}>
      <div className="zone-heading">
        <div><p className="eyebrow">VÙNG GIÁM SÁT</p><h2>Phát hiện xâm nhập</h2></div>
        <button
          type="button"
          className={zoneConfig.enabled ? 'active' : ''}
          aria-pressed={zoneConfig.enabled}
          onClick={onToggleEnabled}
        >
          {zoneConfig.enabled ? 'ĐANG BẬT' : 'ĐANG TẮT'}
        </button>
      </div>
      <p className="zone-copy">Đặt một vùng chữ nhật theo phần trăm khung hình. Cảnh báo chỉ bật sau nhiều lần thấy đúng người trong vùng.</p>
      <div className="zone-grid">
        {([
          ['left', 'TRÁI', 0, 95],
          ['top', 'TRÊN', 0, 95],
          ['width', 'RỘNG', 5, 100],
          ['height', 'CAO', 5, 100],
        ] as const).map(([field, label, min, max]) => (
          <label key={field}>
            <span>{label} (%)</span>
            <input
              type="number"
              min={min}
              max={max}
              step="1"
              inputMode="decimal"
              value={zoneDraft[field]}
              onChange={(event) => onZoneDraftChange({ ...zoneDraft, [field]: event.target.value })}
            />
          </label>
        ))}
      </div>
      {zoneError && <p className="zone-error" role="alert">{zoneError}</p>}
      <div className="zone-actions">
        <button type="button" onClick={onSave}>Lưu vùng</button>
        <small>Mặc định tắt · cấu hình chỉ lưu trong trình duyệt này</small>
      </div>
    </div>
  );
}
