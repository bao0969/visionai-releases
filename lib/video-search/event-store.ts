import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export type VideoEventAttributes = Record<string, string | number | boolean | null>;
export type VideoEvent = {
  id: string;
  cameraId: string;
  cameraName: string;
  objectType: string;
  label: string;
  attributes: VideoEventAttributes;
  zone: string;
  confidence: number;
  occurredAt: string;
  snapshot: string | null;
  createdAt: string;
  source: string | null;
  sourceEventId: string | null;
};
export type VideoEventInput = Partial<Pick<VideoEvent, 'id' | 'createdAt' | 'source' | 'sourceEventId'>> & Omit<VideoEvent, 'id' | 'createdAt' | 'source' | 'sourceEventId'>;
export type VideoEventFilters = {
  cameraId?: string;
  objectType?: string;
  attributes?: Record<string, string | number>;
  zoneOrCamera?: string;
  startTime?: string;
  endTime?: string;
  count?: number;
  limit?: number;
};
export type SearchHistoryRecord = { id: string; query: string; parsedQuery: unknown; resultCount: number; createdAt: string };

type VideoEventRow = {
  id: string; camera_id: string; camera_name: string; object_type: string; label: string;
  attributes: string; zone: string; confidence: number; occurred_at: string; snapshot: string | null; created_at: string;
  source: string | null; source_event_id: string | null;
};
type SearchHistoryRow = { id: string; query: string; parsed_query: string; result_count: number; created_at: string };

let database: Database.Database | null | undefined;
let warned = false;

const DEFAULT_VIDEO_EVENT_DEDUP_SECONDS = 10;

export function getVideoEventDedupSeconds() {
  const configured = process.env.VIDEO_EVENT_DEDUP_SECONDS;
  if (!configured || !/^\d+$/.test(configured)) return DEFAULT_VIDEO_EVENT_DEDUP_SECONDS;
  const seconds = Number(configured);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : DEFAULT_VIDEO_EVENT_DEDUP_SECONDS;
}

export const VIDEO_EVENT_DEDUP_SECONDS = DEFAULT_VIDEO_EVENT_DEDUP_SECONDS;

function warnUnavailable(error: unknown) {
  if (warned) return;
  warned = true;
  console.warn('[video-search] SQLite store unavailable; continuing with an empty store.', {
    error: error instanceof Error ? error.message : String(error),
  });
}

function getDatabase() {
  if (database !== undefined) return database;
  try {
    const filename = process.env.VISIONAI_VIDEO_EVENTS_DB || path.join(process.cwd(), 'data', 'video-events.db');
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
    database = new Database(filename);
    database.pragma('journal_mode = WAL');
    database.exec(`
      CREATE TABLE IF NOT EXISTS video_events (
        id TEXT PRIMARY KEY, camera_id TEXT NOT NULL, camera_name TEXT NOT NULL,
        object_type TEXT NOT NULL, label TEXT NOT NULL, attributes TEXT NOT NULL,
        zone TEXT NOT NULL, confidence REAL NOT NULL, occurred_at TEXT NOT NULL,
        snapshot TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS search_history (
        id TEXT PRIMARY KEY, query TEXT NOT NULL, parsed_query TEXT NOT NULL,
        result_count INTEGER NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_video_events_camera_id ON video_events(camera_id);
      CREATE INDEX IF NOT EXISTS idx_video_events_occurred_at ON video_events(occurred_at);
      CREATE INDEX IF NOT EXISTS idx_video_events_object_type ON video_events(object_type);
      CREATE INDEX IF NOT EXISTS idx_video_events_zone ON video_events(zone);
      CREATE INDEX IF NOT EXISTS idx_video_events_dedup
        ON video_events(camera_id, object_type, occurred_at DESC, zone);
    `);
    const columns = database.pragma('table_info(video_events)') as Array<{ name: string }>;
    if (!columns.some((column) => column.name === 'source')) database.exec('ALTER TABLE video_events ADD COLUMN source TEXT');
    if (!columns.some((column) => column.name === 'source_event_id')) database.exec('ALTER TABLE video_events ADD COLUMN source_event_id TEXT');
    database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_video_events_source_event
      ON video_events(source, source_event_id) WHERE source IS NOT NULL AND source_event_id IS NOT NULL`);
  } catch (error) {
    database = null;
    warnUnavailable(error);
  }
  return database;
}

function safeAttributes(value: string): VideoEventAttributes {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function foldVietnamese(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

function mapEvent(row: VideoEventRow): VideoEvent {
  return {
    id: row.id, cameraId: row.camera_id, cameraName: row.camera_name, objectType: row.object_type,
    label: row.label, attributes: safeAttributes(row.attributes), zone: row.zone,
    confidence: row.confidence, occurredAt: row.occurred_at, snapshot: row.snapshot, createdAt: row.created_at,
    source: row.source, sourceEventId: row.source_event_id,
  };
}

export function insertVideoEvent(input: VideoEventInput): VideoEvent | null {
  const db = getDatabase();
  if (!db) return null;
  const event: VideoEvent = {
    ...input, id: input.id || crypto.randomUUID(), createdAt: input.createdAt || new Date().toISOString(),
    source: input.source || null, sourceEventId: input.sourceEventId || null,
  };
  try {
    return db.transaction(() => {
      if (event.source && event.sourceEventId) {
        const sourced = db.prepare('SELECT * FROM video_events WHERE source = ? AND source_event_id = ?')
          .get(event.source, event.sourceEventId) as VideoEventRow | undefined;
        if (sourced) return mapEvent(sourced);
      } else {
        const occurredAtMs = Date.parse(event.occurredAt);
        if (Number.isFinite(occurredAtMs)) {
          const lowerBound = new Date(occurredAtMs - getVideoEventDedupSeconds() * 1000).toISOString();
          const candidates = db.prepare(`SELECT * FROM video_events
            WHERE source IS NULL AND camera_id = ? AND occurred_at >= ? AND occurred_at <= ?
              AND (object_type = ? COLLATE NOCASE OR json_extract(attributes, '$.track_id') = ?)
            ORDER BY occurred_at DESC LIMIT 20`)
            .all(event.cameraId, lowerBound, event.occurredAt, event.objectType, event.attributes.track_id ?? null) as VideoEventRow[];
          const trackId = event.attributes.track_id;
          const duplicate = candidates.find((row) => {
            const candidate = mapEvent(row);
            const candidateTrackId = candidate.attributes.track_id;
            if (trackId != null && candidateTrackId != null) return String(trackId) === String(candidateTrackId);
            return candidate.objectType.toLowerCase() === event.objectType.toLowerCase()
              && (!candidate.zone || !event.zone || candidate.zone.toLowerCase() === event.zone.toLowerCase());
          });
          if (duplicate) {
            const existing = mapEvent(duplicate);
            const betterEvidence = event.confidence > existing.confidence;
            db.prepare(`UPDATE video_events SET occurred_at = ?, confidence = ?, snapshot = ? WHERE id = ?`)
              .run(event.occurredAt, betterEvidence ? event.confidence : existing.confidence,
                betterEvidence && event.snapshot ? event.snapshot : existing.snapshot, existing.id);
            return mapEvent(db.prepare('SELECT * FROM video_events WHERE id = ?').get(existing.id) as VideoEventRow);
          }
        }
      }
      db.prepare(`INSERT INTO video_events
        (id, camera_id, camera_name, object_type, label, attributes, zone, confidence, occurred_at, snapshot, created_at, source, source_event_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(event.id, event.cameraId, event.cameraName, event.objectType, event.label, JSON.stringify(event.attributes),
          event.zone, event.confidence, event.occurredAt, event.snapshot, event.createdAt, event.source, event.sourceEventId);
      return event;
    })();
  } catch (error) {
    if (event.source && event.sourceEventId) {
      try {
        const existing = db.prepare('SELECT * FROM video_events WHERE source = ? AND source_event_id = ?')
          .get(event.source, event.sourceEventId) as VideoEventRow | undefined;
        if (existing) return mapEvent(existing);
      } catch { /* The store remains fail-soft below. */ }
    }
    warnUnavailable(error);
    return null;
  }
}

export function queryVideoEvents(filters: VideoEventFilters = {}): VideoEvent[] {
  const db = getDatabase();
  if (!db) return [];
  const clauses: string[] = [];
  const values: Array<string | number> = [];
  if (filters.cameraId) { clauses.push('camera_id = ?'); values.push(filters.cameraId); }
  if (filters.objectType) { clauses.push('object_type = ? COLLATE NOCASE'); values.push(filters.objectType); }
  if (filters.startTime) { clauses.push('occurred_at >= ?'); values.push(filters.startTime); }
  if (filters.endTime) { clauses.push('occurred_at <= ?'); values.push(filters.endTime); }
  for (const [key, value] of Object.entries(filters.attributes || {})) {
    clauses.push(`LOWER(CAST(json_extract(attributes, '$.${key}') AS TEXT)) = LOWER(?)`);
    values.push(String(value));
  }
  if (filters.count) { clauses.push(`CAST(json_extract(attributes, '$.count') AS INTEGER) = ?`); values.push(filters.count); }
  const limit = Math.min(Math.max(filters.limit || 100, 1), 500);
  try {
    const rows = db.prepare(`SELECT * FROM video_events ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
      ORDER BY occurred_at DESC LIMIT ?`).all(...values, filters.zoneOrCamera ? 500 : limit) as VideoEventRow[];
    const events = rows.map(mapEvent);
    if (!filters.zoneOrCamera) return events;
    const location = foldVietnamese(filters.zoneOrCamera);
    return events.filter((event) => foldVietnamese(`${event.zone} ${event.cameraName}`).includes(location)).slice(0, limit);
  } catch (error) { warnUnavailable(error); return []; }
}

export function insertSearchHistory(query: string, parsedQuery: unknown, resultCount: number): SearchHistoryRecord | null {
  const db = getDatabase();
  if (!db) return null;
  const record = { id: crypto.randomUUID(), query, parsedQuery, resultCount, createdAt: new Date().toISOString() };
  try {
    db.prepare('INSERT INTO search_history (id, query, parsed_query, result_count, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(record.id, record.query, JSON.stringify(record.parsedQuery), record.resultCount, record.createdAt);
    return record;
  } catch (error) { warnUnavailable(error); return null; }
}

export function listSearchHistory(limit = 20): SearchHistoryRecord[] {
  const db = getDatabase();
  if (!db) return [];
  try {
    const rows = db.prepare('SELECT * FROM search_history ORDER BY created_at DESC LIMIT ?')
      .all(Math.min(Math.max(limit, 1), 100)) as SearchHistoryRow[];
    return rows.map((row) => ({ id: row.id, query: row.query, parsedQuery: JSON.parse(row.parsed_query), resultCount: row.result_count, createdAt: row.created_at }));
  } catch (error) { warnUnavailable(error); return []; }
}

/** Test-only lifecycle hook; production code keeps one lazy process-level connection. */
export function closeVideoEventStoreForTests() {
  database?.close();
  database = undefined;
  warned = false;
}
