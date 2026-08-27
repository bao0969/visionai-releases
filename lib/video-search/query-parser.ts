import { parseVietnameseTimeExpression } from './time-parser.ts';

export type ParsedVideoSearchQuery = {
  objectType?: string;
  attributes: Record<string, string | number>;
  zoneOrCamera?: string;
  startTime?: string;
  endTime?: string;
  count?: number;
};

function foldVietnamese(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

const objectRules: Array<[RegExp, string]> = [
  [/\bxe\s+may\b/, 'motorcycle'],
  [/\bxe\s+tai\b/, 'truck'],
  [/\bxe\s+dap\b/, 'bicycle'],
  [/\b(?:o\s*to|xe\s+hoi|xe)\b/, 'car'],
  [/\b(?:nguoi|ai)\b/, 'person'],
  [/\bdong\s+vat\b/, 'animal'],
];

const colors: Array<[RegExp, string]> = [
  [/\b(?:do|red)\b/, 'red'], [/\b(?:trang|white)\b/, 'white'],
  [/\b(?:den|black)\b/, 'black'], [/\b(?:xanh|blue|green)\b/, 'blue-green'],
  [/\b(?:vang|yellow)\b/, 'yellow'], [/\b(?:xam|gray|grey)\b/, 'gray'],
];

/** COCO has individual animal labels rather than an `animal` class. The
 * category is retained here so future ingesters can normalize those labels. */
export function parseVideoSearchQuery(query: string): ParsedVideoSearchQuery {
  const parsed: ParsedVideoSearchQuery = { attributes: {} };
  try {
    const raw = typeof query === 'string' ? query : '';
    const text = foldVietnamese(raw);
    const objectType = objectRules.find(([pattern]) => pattern.test(text))?.[1];
    if (objectType) parsed.objectType = objectType;

    const color = colors.find(([pattern]) => pattern.test(text))?.[1];
    if (color) {
      const vehicle = ['car', 'motorcycle', 'truck', 'bicycle'].includes(parsed.objectType || '');
      parsed.attributes[vehicle ? 'vehicle_color' : 'clothing_color'] = color;
    }

    const count = /\b(\d{1,3})\s+(?:nguoi|xe|con)\b/.exec(text);
    if (count && Number(count[1]) > 0) parsed.count = Number(count[1]);

    const camera = /\bcamera\s*\d+\b/.exec(text);
    const zone = /\b(?:bai\s+xe|cua\s+(?:chinh|truoc|sau)|san\s+truoc|cong|gate|kho|warehouse|parking)\b/.exec(text);
    if (camera) parsed.zoneOrCamera = camera[0];
    else if (zone) parsed.zoneOrCamera = zone[0];

    const time = parseVietnameseTimeExpression(raw);
    if (time) {
      parsed.startTime = time.startTime;
      parsed.endTime = time.endTime;
    }
  } catch {
    // Search input is untrusted free text; partial parsing is always preferable to failure.
  }
  return parsed;
}
