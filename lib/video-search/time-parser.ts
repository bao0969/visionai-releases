export type ParsedTimeRange = { startTime: string; endTime: string };

const BANGKOK_OFFSET_HOURS = 7;

function foldVietnamese(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

function bangkokParts(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return { year: value('year'), month: value('month'), day: value('day') };
}

function bangkokDate(parts: { year: number; month: number; day: number }, hour = 0, minute = 0, second = 0, millisecond = 0) {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, hour - BANGKOK_OFFSET_HOURS, minute, second, millisecond));
}

function dayParts(date: Date, dayOffset = 0) {
  const parts = bangkokParts(date);
  const shifted = bangkokDate(parts);
  shifted.setUTCDate(shifted.getUTCDate() + dayOffset);
  return bangkokParts(shifted);
}

function range(start: Date, end: Date): ParsedTimeRange {
  return { startTime: start.toISOString(), endTime: end.toISOString() };
}

/** Parses Vietnamese expressions such as "hôm nay" and "từ 14h đến 16h".
 * Returned instants are UTC ISO strings, calculated from Bangkok wall-clock time. */
export function parseVietnameseTimeExpression(query: string, now = new Date()): ParsedTimeRange | null {
  if (typeof query !== 'string' || !query.trim() || Number.isNaN(now.getTime())) return null;
  const text = foldVietnamese(query);
  const today = dayParts(now);
  const endOfToday = bangkokDate(today, 23, 59, 59, 999);

  const hourRange = /\btu\s+(\d{1,2})\s*(?:h|gio)?\s+den\s+(\d{1,2})\s*(?:h|gio)?\b/.exec(text);
  if (hourRange) {
    const startHour = Number(hourRange[1]);
    const endHour = Number(hourRange[2]);
    if (startHour <= 23 && endHour <= 24 && startHour <= endHour) {
      return range(bangkokDate(today, startHour), endHour === 24 ? endOfToday : bangkokDate(today, endHour, 59, 59, 999));
    }
  }

  const minutesAgo = /\b(\d{1,4})\s+phut\s+truoc\b/.exec(text);
  if (minutesAgo) {
    const minutes = Number(minutesAgo[1]);
    if (minutes > 0) return range(new Date(now.getTime() - minutes * 60_000), now);
  }

  const aroundMorning = /\bkhoang\s+(\d{1,2})\s+(?:h|gio)\s+sang\b/.exec(text);
  if (aroundMorning) {
    const hour = Number(aroundMorning[1]);
    if (hour <= 11) return range(bangkokDate(today, hour, 0), bangkokDate(today, hour, 59, 59, 999));
  }

  const after = /\bsau\s+(\d{1,2})(?:h|\s*gio)\b/.exec(text);
  if (after) {
    const hour = Number(after[1]);
    if (hour <= 23) return range(bangkokDate(today, hour), endOfToday);
  }

  const before = /\btruoc\s+(\d{1,2})(?:h|\s*gio)\b/.exec(text);
  if (before) {
    const hour = Number(before[1]);
    if (hour <= 23) return range(bangkokDate(today), bangkokDate(today, hour));
  }

  if (/\btoi\s+qua\b/.test(text)) {
    const yesterday = dayParts(now, -1);
    return range(bangkokDate(yesterday, 18), bangkokDate(yesterday, 23, 59, 59, 999));
  }
  if (/\bsang\s+nay\b/.test(text)) {
    return range(bangkokDate(today), bangkokDate(today, 11, 59, 59, 999));
  }
  if (/\btrua\s+nay\b/.test(text)) return range(bangkokDate(today, 11), bangkokDate(today, 13, 59, 59, 999));
  if (/\bchieu\s+nay\b/.test(text)) return range(bangkokDate(today, 12), bangkokDate(today, 17, 59, 59, 999));
  if (/\btoi\s+nay\b/.test(text)) return range(bangkokDate(today, 18), endOfToday);
  if (/\bhom\s+qua\b/.test(text)) {
    const yesterday = dayParts(now, -1);
    return range(bangkokDate(yesterday), bangkokDate(yesterday, 23, 59, 59, 999));
  }
  if (/\bhom\s+nay\b/.test(text)) return range(bangkokDate(today), endOfToday);

  const dayPartHour = /\b(\d{1,2})\s*(?:h|gio)\s*(sang|toi)\b/.exec(text);
  if (dayPartHour) {
    const rawHour = Number(dayPartHour[1]);
    const hour = dayPartHour[2] === 'toi' && rawHour >= 1 && rawHour <= 11 ? rawHour + 12 : rawHour;
    if (hour <= 23 && (dayPartHour[2] !== 'sang' || rawHour <= 11)) {
      return range(bangkokDate(today, hour), bangkokDate(today, hour, 59, 59, 999));
    }
  }
  const bareHour = /\b(\d{1,2})\s*(?:h|gio)\b/.exec(text);
  if (bareHour) {
    const hour = Number(bareHour[1]);
    if (hour <= 23) return range(bangkokDate(today, hour), bangkokDate(today, hour, 59, 59, 999));
  }
  return null;
}
