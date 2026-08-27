import { insertVideoEvent, type VideoEvent } from './event-store.ts';

export const LEGACY_ALERT_SOURCE = 'legacy-localstorage';
export const MAX_LEGACY_ALERTS_PER_IMPORT = 200;
const MAX_SNAPSHOT_BYTES = 6 * 1024 * 1024;

export type LegacyImportResult = { imported: number; skipped_duplicate: number; skipped_invalid: number; total: number };

function foldVietnamese(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

export function parseLegacyAlertTime(value: string, fallback = new Date()) {
  const match = /^\s*(\d{1,2}):(\d{2}):(\d{2})\s*,?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(value);
  if (match) {
    const [, hourText, minuteText, secondText, dayText, monthText, yearText] = match;
    const hour = Number(hourText); const minute = Number(minuteText); const second = Number(secondText);
    const day = Number(dayText); const month = Number(monthText); const year = Number(yearText);
    const timestamp = Date.UTC(year, month - 1, day, hour - 7, minute, second);
    const date = new Date(timestamp);
    if (hour <= 23 && minute <= 59 && second <= 59 && month >= 1 && month <= 12 && day >= 1 && day <= 31
        && new Date(timestamp + 7 * 3_600_000).getUTCFullYear() === year
        && new Date(timestamp + 7 * 3_600_000).getUTCMonth() === month - 1
        && new Date(timestamp + 7 * 3_600_000).getUTCDate() === day) return date.toISOString();
  }
  return fallback.toISOString();
}

export function importLegacyAlerts(input: unknown, now = new Date()): LegacyImportResult {
  const records = Array.isArray(input) ? input.slice(0, MAX_LEGACY_ALERTS_PER_IMPORT) : [];
  const result: LegacyImportResult = { imported: 0, skipped_duplicate: 0, skipped_invalid: 0, total: records.length };
  for (const record of records) {
    try {
      if (!record || typeof record !== 'object' || Array.isArray(record)) { result.skipped_invalid += 1; continue; }
      const value = record as Record<string, unknown>;
      const id = typeof value.id === 'string' ? value.id.trim().slice(0, 200) : '';
      const label = typeof value.label === 'string' ? value.label.trim().slice(0, 300) : '';
      const level = value.level === 'warning' || value.level === 'danger' ? value.level : '';
      const time = typeof value.time === 'string' ? value.time : '';
      const image = value.image;
      const validImage = image === undefined || (typeof image === 'string' && image.length <= MAX_SNAPSHOT_BYTES
        && /^data:image\/(?:jpeg|png|webp);base64,/i.test(image));
      if (!id || !label || !level || !time || !validImage) { result.skipped_invalid += 1; continue; }

      const requestedId = crypto.randomUUID();
      const event: VideoEvent | null = insertVideoEvent({
        id: requestedId,
        cameraId: 'legacy', cameraName: 'Lịch sử cũ (trước Video Search)',
        objectType: /\bnguoi\b/i.test(foldVietnamese(label)) ? 'person' : 'event',
        label, attributes: { level }, zone: '', confidence: 0,
        occurredAt: parseLegacyAlertTime(time, now), snapshot: typeof image === 'string' ? image : null,
        source: LEGACY_ALERT_SOURCE, sourceEventId: id,
      });
      if (!event) { result.skipped_invalid += 1; continue; }
      if (event.id === requestedId) result.imported += 1;
      else result.skipped_duplicate += 1;
    } catch { result.skipped_invalid += 1; }
  }
  return result;
}
