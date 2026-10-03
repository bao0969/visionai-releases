export type NormalizedPoint = Readonly<{ x: number; y: number }>;

export type PersonBox = Readonly<{
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}>;

export type ZoneValidation =
  | Readonly<{ valid: true; polygon: readonly NormalizedPoint[] }>
  | Readonly<{ valid: false; error: string }>;

export type IntrusionZoneConfig = Readonly<{
  version: 1;
  enabled: boolean;
  polygon: readonly NormalizedPoint[];
}>;

export type ZoneConfigParse =
  | Readonly<{ valid: true; config: IntrusionZoneConfig; restored: boolean }>
  | Readonly<{ valid: false; config: IntrusionZoneConfig; restored: false; error: string }>;

export type IntrusionTrack = Readonly<{
  id: number;
  box: PersonBox;
  firstSeenAt: number;
  lastSeenAt: number;
  outsideSeen: boolean;
  inside: boolean;
  insideSince: number | null;
  insideObservations: number;
  confirmed: boolean;
}>;

export type IntrusionTrackerState = Readonly<{
  nextTrackId: number;
  lastUpdatedAt: number | null;
  tracks: readonly IntrusionTrack[];
}>;

export type IntrusionEvent = Readonly<{
  trackId: number;
  observedAt: number;
  footpoint: NormalizedPoint;
}>;

export type IntrusionUpdate = Readonly<{
  state: IntrusionTrackerState;
  events: readonly IntrusionEvent[];
  activeTrackIds: readonly number[];
}>;

export type IntrusionOptions = Readonly<{
  trackTtlMs: number;
  minimumIou: number;
  minimumInsideObservations: number;
  entryConfirmMs: number;
  firstSeenInsideConfirmMs: number;
}>;

export const DEFAULT_INTRUSION_OPTIONS: IntrusionOptions = Object.freeze({
  trackTtlMs: 1_600,
  minimumIou: 0.15,
  minimumInsideObservations: 2,
  entryConfirmMs: 800,
  firstSeenInsideConfirmMs: 1_500,
});

export const DEFAULT_INTRUSION_POLYGON: readonly NormalizedPoint[] = Object.freeze([
  Object.freeze({ x: 0.20, y: 0.20 }),
  Object.freeze({ x: 0.80, y: 0.20 }),
  Object.freeze({ x: 0.80, y: 0.90 }),
  Object.freeze({ x: 0.20, y: 0.90 }),
]);

export const DEFAULT_INTRUSION_ZONE_CONFIG: IntrusionZoneConfig = Object.freeze({
  version: 1,
  enabled: false,
  polygon: DEFAULT_INTRUSION_POLYGON,
});

const EPSILON = 1e-9;
const MINIMUM_POLYGON_AREA = 0.0025;

function finite(value: number) {
  return Number.isFinite(value);
}

function samePoint(a: NormalizedPoint, b: NormalizedPoint) {
  return Math.abs(a.x - b.x) <= EPSILON && Math.abs(a.y - b.y) <= EPSILON;
}

function cross(a: NormalizedPoint, b: NormalizedPoint, c: NormalizedPoint) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(a: NormalizedPoint, b: NormalizedPoint, point: NormalizedPoint) {
  return Math.abs(cross(a, b, point)) <= EPSILON
    && point.x >= Math.min(a.x, b.x) - EPSILON
    && point.x <= Math.max(a.x, b.x) + EPSILON
    && point.y >= Math.min(a.y, b.y) - EPSILON
    && point.y <= Math.max(a.y, b.y) + EPSILON;
}

function segmentsIntersect(
  a1: NormalizedPoint,
  a2: NormalizedPoint,
  b1: NormalizedPoint,
  b2: NormalizedPoint,
) {
  const c1 = cross(a1, a2, b1);
  const c2 = cross(a1, a2, b2);
  const c3 = cross(b1, b2, a1);
  const c4 = cross(b1, b2, a2);
  if (((c1 > EPSILON && c2 < -EPSILON) || (c1 < -EPSILON && c2 > EPSILON))
      && ((c3 > EPSILON && c4 < -EPSILON) || (c3 < -EPSILON && c4 > EPSILON))) {
    return true;
  }
  return (Math.abs(c1) <= EPSILON && onSegment(a1, a2, b1))
    || (Math.abs(c2) <= EPSILON && onSegment(a1, a2, b2))
    || (Math.abs(c3) <= EPSILON && onSegment(b1, b2, a1))
    || (Math.abs(c4) <= EPSILON && onSegment(b1, b2, a2));
}

function polygonArea(points: readonly NormalizedPoint[]) {
  let twiceArea = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    twiceArea += current.x * next.y - next.x * current.y;
  }
  return Math.abs(twiceArea) / 2;
}

export function validateNormalizedPolygon(candidate: unknown): ZoneValidation {
  if (!Array.isArray(candidate) || candidate.length < 3 || candidate.length > 12) {
    return { valid: false, error: 'Vùng giám sát phải có từ 3 đến 12 điểm.' };
  }
  const points: NormalizedPoint[] = [];
  for (const rawPoint of candidate) {
    if (!rawPoint || typeof rawPoint !== 'object') {
      return { valid: false, error: 'Mỗi đỉnh vùng giám sát phải là một tọa độ.' };
    }
    const { x, y } = rawPoint as { x?: unknown; y?: unknown };
    if (typeof x !== 'number' || typeof y !== 'number' || !finite(x) || !finite(y)
        || x < 0 || x > 1 || y < 0 || y > 1) {
      return { valid: false, error: 'Tọa độ vùng giám sát phải nằm trong khoảng 0–1.' };
    }
    points.push({ x, y });
  }
  for (let left = 0; left < points.length; left += 1) {
    for (let right = left + 1; right < points.length; right += 1) {
      if (samePoint(points[left], points[right])) {
        return { valid: false, error: 'Vùng giám sát không được có hai đỉnh trùng nhau.' };
      }
    }
  }
  if (polygonArea(points) < MINIMUM_POLYGON_AREA) {
    return { valid: false, error: 'Vùng giám sát quá nhỏ hoặc không có diện tích.' };
  }
  for (let first = 0; first < points.length; first += 1) {
    const firstNext = (first + 1) % points.length;
    for (let second = first + 1; second < points.length; second += 1) {
      const secondNext = (second + 1) % points.length;
      const adjacent = first === second || firstNext === second || secondNext === first;
      if (adjacent) continue;
      if (segmentsIntersect(points[first], points[firstNext], points[second], points[secondNext])) {
        return { valid: false, error: 'Các cạnh vùng giám sát không được tự cắt nhau.' };
      }
    }
  }
  return {
    valid: true,
    polygon: points.map((point) => Object.freeze({ ...point })),
  };
}

export function rectangleToNormalizedPolygon(
  leftPercent: number,
  topPercent: number,
  widthPercent: number,
  heightPercent: number,
): ZoneValidation {
  const values = [leftPercent, topPercent, widthPercent, heightPercent];
  if (values.some((value) => !finite(value))) {
    return { valid: false, error: 'Thông số vùng giám sát phải là số hữu hạn.' };
  }
  if (leftPercent < 0 || topPercent < 0 || widthPercent < 5 || heightPercent < 5
      || leftPercent + widthPercent > 100 || topPercent + heightPercent > 100) {
    return { valid: false, error: 'Vùng phải nằm trong khung hình và rộng/cao ít nhất 5%.' };
  }
  return validateNormalizedPolygon([
    { x: leftPercent / 100, y: topPercent / 100 },
    { x: (leftPercent + widthPercent) / 100, y: topPercent / 100 },
    { x: (leftPercent + widthPercent) / 100, y: (topPercent + heightPercent) / 100 },
    { x: leftPercent / 100, y: (topPercent + heightPercent) / 100 },
  ]);
}

/** Parse untrusted browser storage without ever enabling the feature on error. */
export function parseIntrusionZoneConfig(serialized: string | null): ZoneConfigParse {
  if (serialized === null) {
    return { valid: true, config: DEFAULT_INTRUSION_ZONE_CONFIG, restored: false };
  }
  let candidate: unknown;
  try {
    candidate = JSON.parse(serialized);
  } catch {
    return {
      valid: false,
      config: DEFAULT_INTRUSION_ZONE_CONFIG,
      restored: false,
      error: 'Cấu hình vùng giám sát đã lưu không phải JSON hợp lệ.',
    };
  }
  if (!candidate || typeof candidate !== 'object') {
    return {
      valid: false,
      config: DEFAULT_INTRUSION_ZONE_CONFIG,
      restored: false,
      error: 'Cấu hình vùng giám sát đã lưu không hợp lệ.',
    };
  }
  const raw = candidate as { version?: unknown; enabled?: unknown; polygon?: unknown };
  if (raw.version !== 1 || typeof raw.enabled !== 'boolean') {
    return {
      valid: false,
      config: DEFAULT_INTRUSION_ZONE_CONFIG,
      restored: false,
      error: 'Phiên bản hoặc trạng thái vùng giám sát không hợp lệ.',
    };
  }
  const checkedPolygon = validateNormalizedPolygon(raw.polygon);
  if (!checkedPolygon.valid) {
    return {
      valid: false,
      config: DEFAULT_INTRUSION_ZONE_CONFIG,
      restored: false,
      error: checkedPolygon.error,
    };
  }
  return {
    valid: true,
    restored: true,
    config: {
      version: 1,
      enabled: raw.enabled,
      polygon: checkedPolygon.polygon,
    },
  };
}

export function serializeIntrusionZoneConfig(config: IntrusionZoneConfig) {
  const polygon = validateNormalizedPolygon(config.polygon);
  if (config.version !== 1 || typeof config.enabled !== 'boolean' || !polygon.valid) {
    throw new TypeError('Không thể lưu cấu hình vùng giám sát không hợp lệ.');
  }
  return JSON.stringify({ version: 1, enabled: config.enabled, polygon: polygon.polygon });
}

export function pointInPolygon(point: NormalizedPoint, polygon: readonly NormalizedPoint[]) {
  if (!finite(point.x) || !finite(point.y)) return false;
  let inside = false;
  for (let current = 0, previous = polygon.length - 1; current < polygon.length; previous = current, current += 1) {
    const a = polygon[previous];
    const b = polygon[current];
    if (onSegment(a, b, point)) return true;
    const crossesRay = (a.y > point.y) !== (b.y > point.y)
      && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
    if (crossesRay) inside = !inside;
  }
  return inside;
}

export function footpoint(box: PersonBox, frameWidth: number, frameHeight: number): NormalizedPoint {
  if (!finite(frameWidth) || !finite(frameHeight) || frameWidth <= 0 || frameHeight <= 0) {
    throw new RangeError('Kích thước khung hình phải lớn hơn 0.');
  }
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return {
    x: clamp(((box.x1 + box.x2) / 2) / frameWidth),
    y: clamp(box.y2 / frameHeight),
  };
}

export function boxIou(a: PersonBox, b: PersonBox) {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - intersection;
  return union > 0 ? intersection / union : 0;
}

export function createIntrusionTrackerState(): IntrusionTrackerState {
  return { nextTrackId: 1, lastUpdatedAt: null, tracks: [] };
}

function validBox(box: PersonBox) {
  return [box.x1, box.y1, box.x2, box.y2].every(finite)
    && box.x2 > box.x1 && box.y2 > box.y1;
}

function validateOptions(options: IntrusionOptions) {
  if (![options.trackTtlMs, options.minimumIou, options.minimumInsideObservations,
    options.entryConfirmMs, options.firstSeenInsideConfirmMs].every(finite)
      || options.trackTtlMs <= 0 || options.minimumIou < 0 || options.minimumIou > 1
      || !Number.isInteger(options.minimumInsideObservations) || options.minimumInsideObservations < 2
      || options.entryConfirmMs < 0 || options.firstSeenInsideConfirmMs < options.entryConfirmMs) {
    throw new RangeError('Cấu hình theo dõi vùng giám sát không hợp lệ.');
  }
}

/** A person box, optionally carrying the identity the posture tracker gave it.
 *
 * The decision engine looks people up by that identity, and every other alert
 * names people by it. An intrusion tracker numbering people on its own produced
 * "Xâm nhập · người #3" for someone every other readout called #7, and attached
 * whichever person happened to hold id 3 in the other numbering to the event's
 * confidence. When `trackId` is present it is the identity here too. */
export type IntrusionDetection = PersonBox & Readonly<{ trackId?: number }>;

function externalId(detection: IntrusionDetection) {
  return Number.isInteger(detection.trackId) && (detection.trackId as number) >= 0
    ? detection.trackId as number
    : null;
}

export function updateIntrusionTracks(
  previousState: IntrusionTrackerState,
  detections: readonly IntrusionDetection[],
  polygon: readonly NormalizedPoint[],
  frameWidth: number,
  frameHeight: number,
  now: number,
  options: IntrusionOptions = DEFAULT_INTRUSION_OPTIONS,
): IntrusionUpdate {
  if (!finite(now) || now < 0 || (previousState.lastUpdatedAt !== null && now < previousState.lastUpdatedAt)) {
    throw new RangeError('Mốc thời gian theo dõi phải tăng đơn điệu.');
  }
  if (!finite(frameWidth) || !finite(frameHeight) || frameWidth <= 0 || frameHeight <= 0) {
    throw new RangeError('Kích thước khung hình phải lớn hơn 0.');
  }
  const checkedPolygon = validateNormalizedPolygon(polygon);
  if (!checkedPolygon.valid) throw new RangeError(checkedPolygon.error);
  validateOptions(options);

  const usableDetections = detections.filter(validBox);
  const tracks = previousState.tracks
    .filter((track) => now - track.lastSeenAt <= options.trackTtlMs)
    .map((track) => ({ ...track }));
  const associations: Array<{ trackIndex: number; detectionIndex: number; iou: number }> = [];
  const externalIds = new Set(usableDetections.map(externalId).filter((id): id is number => id !== null));
  tracks.forEach((track, trackIndex) => {
    usableDetections.forEach((detection, detectionIndex) => {
      const id = externalId(detection);
      if (id !== null) {
        // Identity is given: the same id is the same person, whatever the overlap.
        if (id === track.id) associations.push({ trackIndex, detectionIndex, iou: Number.POSITIVE_INFINITY });
        return;
      }
      // A track that belongs to an identified person this frame is not
      // available to an anonymous box.
      if (externalIds.has(track.id)) return;
      const iou = boxIou(track.box, detection);
      if (iou >= options.minimumIou) associations.push({ trackIndex, detectionIndex, iou });
    });
  });
  associations.sort((left, right) => right.iou - left.iou);
  const matchedTracks = new Set<number>();
  const matchedDetections = new Set<number>();
  const events: IntrusionEvent[] = [];

  for (const association of associations) {
    if (matchedTracks.has(association.trackIndex) || matchedDetections.has(association.detectionIndex)) continue;
    matchedTracks.add(association.trackIndex);
    matchedDetections.add(association.detectionIndex);
    const previous = tracks[association.trackIndex];
    const box = usableDetections[association.detectionIndex];
    const point = footpoint(box, frameWidth, frameHeight);
    const inside = pointInPolygon(point, checkedPolygon.polygon);
    if (!inside) {
      tracks[association.trackIndex] = {
        ...previous,
        box,
        lastSeenAt: now,
        outsideSeen: true,
        inside: false,
        insideSince: null,
        insideObservations: 0,
        confirmed: false,
      };
      continue;
    }
    const continuingInside = previous.inside && previous.insideSince !== null;
    const insideSince: number = continuingInside ? previous.insideSince! : now;
    const insideObservations = continuingInside ? previous.insideObservations + 1 : 1;
    const requiredDwell = previous.outsideSeen
      ? options.entryConfirmMs
      : options.firstSeenInsideConfirmMs;
    const confirmed = previous.confirmed || (
      insideObservations >= options.minimumInsideObservations
      && now - insideSince >= requiredDwell
    );
    tracks[association.trackIndex] = {
      ...previous,
      box,
      lastSeenAt: now,
      inside: true,
      insideSince,
      insideObservations,
      confirmed,
    };
    if (confirmed && !previous.confirmed) {
      events.push({ trackId: previous.id, observedAt: now, footpoint: point });
    }
  }

  let nextTrackId = Math.max(previousState.nextTrackId, ...[...externalIds].map((id) => id + 1));
  usableDetections.forEach((box, detectionIndex) => {
    if (matchedDetections.has(detectionIndex)) return;
    const point = footpoint(box, frameWidth, frameHeight);
    const inside = pointInPolygon(point, checkedPolygon.polygon);
    const given = externalId(box);
    tracks.push({
      id: given ?? nextTrackId,
      box,
      firstSeenAt: now,
      lastSeenAt: now,
      outsideSeen: !inside,
      inside,
      insideSince: inside ? now : null,
      insideObservations: inside ? 1 : 0,
      confirmed: false,
    });
    if (given === null) nextTrackId += 1;
  });

  const state: IntrusionTrackerState = {
    nextTrackId,
    lastUpdatedAt: now,
    tracks,
  };
  return {
    state,
    events,
    activeTrackIds: tracks
      .filter((track) => track.confirmed && track.inside && now - track.lastSeenAt <= options.trackTtlMs)
      .map((track) => track.id),
  };
}
