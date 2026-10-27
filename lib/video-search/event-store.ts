import path from 'node:path';
import { createDatabaseAdapter, DatabaseUnavailableError, type DatabaseAdapter, type DatabaseValue } from '../db/adapter.ts';
import { addColumnIfMissing } from '../db/migrate.ts';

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

let database: DatabaseAdapter | null | undefined;
let databasePromise: Promise<DatabaseAdapter | null> | undefined;
const unsourcedInsertQueues = new Map<string, Promise<void>>();
let warned = false;

const DEFAULT_VIDEO_EVENT_DEDUP_SECONDS = 10;

export function getVideoEventDedupSeconds() {
  const configured = process.env.VIDEO_EVENT_DEDUP_SECONDS;
  if (!configured || !/^\d+$/.test(configured)) return DEFAULT_VIDEO_EVENT_DEDUP_SECONDS;
  const seconds = Number(configured);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : DEFAULT_VIDEO_EVENT_DEDUP_SECONDS;
}

export const VIDEO_EVENT_DEDUP_SECONDS = DEFAULT_VIDEO_EVENT_DEDUP_SECONDS;

/**
 * What the store is allowed to keep.
 *
 * Nothing bounded this table. Every event and every base64 snapshot stayed for
 * good, and a snapshot is an inline JPEG measured in hundreds of kilobytes — one
 * camera producing an event every dedup window writes thousands of rows a day.
 * The alert history has had these ceilings since it was written; the event store
 * never got them, which on a hosted database is a bill and then an outage.
 *
 * Newest wins. Snapshots are dropped from older rows before the rows themselves
 * go, because the evidence is what costs and the record of what happened is what
 * matters.
 */
const DEFAULT_VIDEO_EVENT_LIMIT = 5_000;
const DEFAULT_VIDEO_EVENT_SNAPSHOT_LIMIT = 200;
const DEFAULT_SEARCH_HISTORY_LIMIT = 200;
/** Base64 of a 720p JPEG runs 100-150 KB, so this is generous. Past it, the row
 * itself becomes the risk: hosted databases cap row size, and one oversized
 * snapshot can fail an insert that should have recorded an event. */
const DEFAULT_SNAPSHOT_MAX_BYTES = 512 * 1024;

function positiveEnvironmentNumber(name: string, fallback: number) {
  const configured = process.env[name];
  if (!configured || !/^\d+$/.test(configured)) return fallback;
  const value = Number(configured);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function getVideoEventLimit() {
  return positiveEnvironmentNumber('VIDEO_EVENT_LIMIT', DEFAULT_VIDEO_EVENT_LIMIT);
}

export function getVideoEventSnapshotLimit() {
  return Math.min(
    positiveEnvironmentNumber('VIDEO_EVENT_SNAPSHOT_LIMIT', DEFAULT_VIDEO_EVENT_SNAPSHOT_LIMIT),
    getVideoEventLimit(),
  );
}

export function getSearchHistoryLimit() {
  return positiveEnvironmentNumber('SEARCH_HISTORY_LIMIT', DEFAULT_SEARCH_HISTORY_LIMIT);
}

export function getSnapshotMaxBytes() {
  return positiveEnvironmentNumber('VIDEO_EVENT_SNAPSHOT_MAX_BYTES', DEFAULT_SNAPSHOT_MAX_BYTES);
}

/** An oversized snapshot is dropped, not the event: the time, camera, label and
 * confidence are the record; the image is evidence the store cannot afford. */
export function snapshotWithinLimit(snapshot: string | null, maxBytes = getSnapshotMaxBytes()) {
  if (!snapshot) return null;
  return Buffer.byteLength(snapshot, 'utf8') <= maxBytes ? snapshot : null;
}

function warnUnavailable(error: unknown) {
  if (warned) return;
  warned = true;
  console.warn('[video-search] Local SQLite store unavailable; continuing with an empty store.', {
    error: error instanceof Error ? error.message : String(error),
  });
}

/** Exported for the same reason as migrateAlertHistory: a deployment check that
 * runs its own copy of the schema proves nothing about the one production uses. */
export async function migrateVideoEvents(database: DatabaseAdapter): Promise<void> {
    await database.batch([
      { sql: `CREATE TABLE IF NOT EXISTS video_events (
        id TEXT PRIMARY KEY, camera_id TEXT NOT NULL, camera_name TEXT NOT NULL,
        object_type TEXT NOT NULL, label TEXT NOT NULL, attributes TEXT NOT NULL,
        zone TEXT NOT NULL, confidence REAL NOT NULL, occurred_at TEXT NOT NULL,
        snapshot TEXT, created_at TEXT NOT NULL
      )` },
      { sql: `CREATE TABLE IF NOT EXISTS search_history (
        id TEXT PRIMARY KEY, query TEXT NOT NULL, parsed_query TEXT NOT NULL,
        result_count INTEGER NOT NULL, created_at TEXT NOT NULL
      )` },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_video_events_camera_id ON video_events(camera_id)' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_video_events_occurred_at ON video_events(occurred_at)' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_video_events_object_type ON video_events(object_type)' },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_video_events_zone ON video_events(zone)' },
      { sql: `CREATE INDEX IF NOT EXISTS idx_video_events_dedup
        ON video_events(camera_id, object_type, occurred_at DESC, zone)` },
    ]);
    await addColumnIfMissing(database, 'video_events', 'source', 'TEXT');
    await addColumnIfMissing(database, 'video_events', 'source_event_id', 'TEXT');
    await database.execute({ sql: `CREATE UNIQUE INDEX IF NOT EXISTS idx_video_events_source_event
      ON video_events(source, source_event_id) WHERE source IS NOT NULL AND source_event_id IS NOT NULL` });
    // Live events carry no upstream id, so the constraint that keeps two
    // instances from recording the same sighting twice has to be derived from
    // the sighting itself. Partial, so rows written before this column existed
    // (dedup_key NULL) neither conflict with each other nor block the index.
    await addColumnIfMissing(database, 'video_events', 'dedup_key', 'TEXT');
    await database.execute({ sql: `CREATE UNIQUE INDEX IF NOT EXISTS idx_video_events_dedup_key
      ON video_events(dedup_key) WHERE dedup_key IS NOT NULL` });
}

async function getDatabase() {
  if (databasePromise) return databasePromise;
  const attempt = (async () => {
    const filename = process.env.VISIONAI_VIDEO_EVENTS_DB || path.join(process.cwd(), 'data', 'video-events.db');
    try {
      database = createDatabaseAdapter({ localFilename: filename });
      await migrateVideoEvents(database);
      return database;
    } catch (error) {
      if (error instanceof DatabaseUnavailableError || database?.kind === 'turso' || process.env.VERCEL === '1') {
        database?.close();
        database = undefined;
        throw error;
      }
      database?.close();
      database = null;
      warnUnavailable(error);
      return null;
    }
  })();
  // A rejected attempt must not stay cached. The store only rethrows when there
  // is no safe fallback (Turso, or any deployment on Vercel), and a serverless
  // instance that cached the rejection would answer every later request from one
  // transient outage until the platform recycled it.
  databasePromise = attempt.catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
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

/**
 * A key two servers derive identically for the same sighting.
 *
 * Deduplicating live events used to be a read of the last few rows followed by a
 * write, serialized by a Map of promises keyed on camera id. That holds inside
 * one process and nowhere else: on Vercel two instances both read, both miss,
 * and both insert, so one person walking past one camera becomes two events —
 * and two alerts.
 *
 * A track id identifies a sighting exactly; without one, the object type and
 * zone are the best available identity. Either way the key is bucketed by the
 * dedup window so it cannot merge sightings hours apart.
 *
 * A bucket has edges: two events a second apart can still land either side of
 * one. `dedupKeysFor` returns the previous bucket as well, and the caller looks
 * for both, which resolves the boundary whenever the earlier row is already
 * visible. What the unique index then guarantees is the part that matters — no
 * two rows for the same key, whatever order the instances arrive in.
 */
export function videoEventDedupKey(
  event: Pick<VideoEvent, 'cameraId' | 'objectType' | 'zone' | 'attributes'>,
  occurredAtMs: number,
  windowSeconds = getVideoEventDedupSeconds(),
): string {
  const trackId = event.attributes.track_id;
  // A phone warning and a knife danger for the same person are two events: keyed
  // on the track alone they merged into one row labelled with the first.
  const behavior = event.attributes.behavior;
  const identity = (trackId == null || trackId === ''
    ? `type:${event.objectType.toLowerCase()}|zone:${(event.zone || '').toLowerCase()}`
    : `track:${String(trackId)}`) + (typeof behavior === 'string' && behavior ? `|behavior:${behavior}` : '');
  const bucket = Math.floor(occurredAtMs / Math.max(1, windowSeconds * 1000));
  return `v1|${event.cameraId}|${identity}|${bucket}`;
}

/** True when a stored row is close enough in time to be the same sighting.
 * Only earlier-or-equal rows qualify, matching the original sliding window. */
function withinDedupWindow(occurredAtMs: number, storedOccurredAt: string, windowSeconds = getVideoEventDedupSeconds()) {
  const storedMs = Date.parse(storedOccurredAt);
  if (!Number.isFinite(storedMs)) return false;
  const delta = occurredAtMs - storedMs;
  return delta >= 0 && delta < Math.max(1, windowSeconds * 1000);
}

/** The sighting's own bucket and the one before it; see videoEventDedupKey. */
export function dedupKeysFor(
  event: Pick<VideoEvent, 'cameraId' | 'objectType' | 'zone' | 'attributes'>,
  occurredAtMs: number,
  windowSeconds = getVideoEventDedupSeconds(),
): { current: string; previous: string } {
  const windowMs = Math.max(1, windowSeconds * 1000);
  return {
    current: videoEventDedupKey(event, occurredAtMs, windowSeconds),
    previous: videoEventDedupKey(event, occurredAtMs - windowMs, windowSeconds),
  };
}

async function serializeUnsourcedInsert<T>(cameraId: string, insert: () => Promise<T>): Promise<T> {
  const previous = unsourcedInsertQueues.get(cameraId) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  unsourcedInsertQueues.set(cameraId, current);
  await previous;
  try {
    return await insert();
  } finally {
    release();
    if (unsourcedInsertQueues.get(cameraId) === current) unsourcedInsertQueues.delete(cameraId);
  }
}

/** Trim the table back to its ceilings. Runs only after a row is actually added,
 * which is the only time the table grows; a merge rewrites a row in place. */
async function pruneVideoEvents(db: DatabaseAdapter) {
  await db.batch([
    {
      sql: `UPDATE video_events SET snapshot = NULL WHERE id IN (
        SELECT id FROM video_events WHERE snapshot IS NOT NULL
        ORDER BY occurred_at DESC, rowid DESC LIMIT -1 OFFSET ?
      )`,
      args: [getVideoEventSnapshotLimit()],
    },
    {
      sql: `DELETE FROM video_events WHERE id IN (
        SELECT id FROM video_events ORDER BY occurred_at DESC, rowid DESC LIMIT -1 OFFSET ?
      )`,
      args: [getVideoEventLimit()],
    },
  ]);
}

export async function insertVideoEvent(input: VideoEventInput): Promise<VideoEvent | null> {
  const db = await getDatabase();
  if (!db) return null;
  const event: VideoEvent = {
    ...input, id: input.id || crypto.randomUUID(), createdAt: input.createdAt || new Date().toISOString(),
    source: input.source || null, sourceEventId: input.sourceEventId || null,
    snapshot: snapshotWithinLimit(input.snapshot),
  };
  try {
    if (event.source && event.sourceEventId) {
      const sourced = (await db.execute({
        sql: 'SELECT * FROM video_events WHERE source = ? AND source_event_id = ?',
        args: [event.source, event.sourceEventId],
      })).rows[0] as VideoEventRow | undefined;
      if (sourced) return mapEvent(sourced);
    } else {
      // Still serialized inside the process, which saves a pointless round trip
      // when one instance handles a burst; correctness across instances comes
      // from the dedup_key unique index, not from this queue.
      return await serializeUnsourcedInsert(event.cameraId, async () => {
        const occurredAtMs = Date.parse(event.occurredAt);
        if (!Number.isFinite(occurredAtMs)) {
          await insertEvent(db, event);
          await pruneVideoEvents(db);
          return event;
        }
        const keys = dedupKeysFor(event, occurredAtMs);

        // Exact match first: whichever instance wrote this sighting, both derive
        // the same key for it.
        const keyed = (await db.execute({
          sql: `SELECT * FROM video_events WHERE dedup_key IN (?, ?)
            ORDER BY occurred_at DESC LIMIT 1`,
          args: [keys.current, keys.previous],
        })).rows[0] as VideoEventRow | undefined;
        // The previous bucket is searched to cover sightings that straddle a
        // bucket edge, and it reaches back further than the window does. The
        // window, not the bucket, decides what counts as the same sighting, so
        // the distance is checked before merging.
        if (keyed && withinDedupWindow(occurredAtMs, keyed.occurred_at)) {
          return mergeEvidence(db, mapEvent(keyed), event);
        }

        // Rows written before dedup_key existed carry NULL, so the original
        // sliding-window scan stays as the path that still recognises them.
        const lowerBound = new Date(occurredAtMs - getVideoEventDedupSeconds() * 1000).toISOString();
        const candidates = (await db.execute({
          sql: `SELECT * FROM video_events
            WHERE source IS NULL AND dedup_key IS NULL AND camera_id = ? AND occurred_at >= ? AND occurred_at <= ?
              AND (object_type = ? COLLATE NOCASE OR json_extract(attributes, '$.track_id') = ?)
            ORDER BY occurred_at DESC LIMIT 20`,
          args: [event.cameraId, lowerBound, event.occurredAt, event.objectType,
            event.attributes.track_id ?? null],
        })).rows as VideoEventRow[];
        const trackId = event.attributes.track_id;
        const duplicate = candidates.find((row) => {
          const candidate = mapEvent(row);
          if (candidate.attributes.behavior !== event.attributes.behavior) return false;
          const candidateTrackId = candidate.attributes.track_id;
          if (trackId != null && candidateTrackId != null) return String(trackId) === String(candidateTrackId);
          return candidate.objectType.toLowerCase() === event.objectType.toLowerCase()
            && (!candidate.zone || !event.zone || candidate.zone.toLowerCase() === event.zone.toLowerCase());
        });
        if (duplicate) return mergeEvidence(db, mapEvent(duplicate), event);

        // Nothing found - but another instance may be at this same line right
        // now. DO NOTHING makes the loser of that race a no-op instead of a
        // second row, and it then merges into whatever the winner wrote.
        const inserted = await insertEvent(db, event, keys.current);
        if (inserted) {
          await pruneVideoEvents(db);
          return event;
        }
        const winner = (await db.execute({
          sql: 'SELECT * FROM video_events WHERE dedup_key = ?',
          args: [keys.current],
        })).rows[0] as VideoEventRow | undefined;
        return winner ? mergeEvidence(db, mapEvent(winner), event) : event;
      });
    }
    await insertEvent(db, event);
    await pruneVideoEvents(db);
    return event;
  } catch (error) {
    if (event.source && event.sourceEventId) {
      try {
        const existing = (await db.execute({
          sql: 'SELECT * FROM video_events WHERE source = ? AND source_event_id = ?',
          args: [event.source, event.sourceEventId],
        })).rows[0] as VideoEventRow | undefined;
        if (existing) return mapEvent(existing);
      } catch {
        if (db.kind === 'turso') throw error;
      }
    }
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return null;
  }
}

/** Fold a repeat sighting into the row that already represents it: keep the
 * stronger evidence, advance the time. Conditional on the row still holding the
 * confidence we read, so the better of two concurrent snapshots wins rather than
 * whichever instance happened to write last. */
async function mergeEvidence(
  db: DatabaseAdapter,
  existing: VideoEvent,
  event: VideoEvent,
): Promise<VideoEvent> {
  const betterEvidence = event.confidence > existing.confidence;
  // The label and attributes (frame, media time, reason) describe the snapshot,
  // so they move with it; otherwise the row showed one frame's image with
  // another frame's description.
  const describe = betterEvidence && event.snapshot ? event : existing;
  const results = await db.batch([
    {
      sql: `UPDATE video_events SET occurred_at = ?, confidence = ?, snapshot = ?, label = ?, attributes = ?
        WHERE id = ? AND confidence <= ?`,
      args: [event.occurredAt, betterEvidence ? event.confidence : existing.confidence,
        describe.snapshot, describe.label, JSON.stringify(describe.attributes),
        existing.id, existing.confidence],
    },
    { sql: 'SELECT * FROM video_events WHERE id = ?', args: [existing.id] },
  ]);
  const row = results[1].rows[0] as VideoEventRow | undefined;
  return row ? mapEvent(row) : existing;
}

/** Returns false when the row was not written because another instance had
 * already claimed this dedup key. */
async function insertEvent(db: DatabaseAdapter, event: VideoEvent, dedupKey: string | null = null) {
  const result = await db.execute({
    sql: `INSERT INTO video_events
      (id, camera_id, camera_name, object_type, label, attributes, zone, confidence, occurred_at, snapshot, created_at, source, source_event_id, dedup_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING`,
    args: [event.id, event.cameraId, event.cameraName, event.objectType, event.label, JSON.stringify(event.attributes),
      event.zone, event.confidence, event.occurredAt, event.snapshot, event.createdAt, event.source,
      event.sourceEventId, dedupKey],
  });
  return result.rowsAffected > 0;
}

/** Every column but the image. A search reads up to 500 candidate rows to rank
 * and filter, and each stored snapshot is an inline JPEG of up to
 * VIDEO_EVENT_SNAPSHOT_MAX_BYTES: reading them all moved megabytes per search
 * to return a handful. Snapshots are fetched afterwards, for the final rows. */
function eventColumns(snapshot: 'snapshot' | 'NULL AS snapshot') {
  return `id, camera_id, camera_name, object_type, label, attributes, zone, confidence,
    occurred_at, ${snapshot}, created_at, source, source_event_id`;
}
/** Bound parameters per hydration statement, well under SQLite's variable cap. */
const HYDRATE_CHUNK = 100;

export type VideoEventQueryOptions = {
  /** False returns every event with `snapshot: null` and reads no image bytes. */
  snapshots?: boolean;
};

/** Fills in the stored snapshot of each event, by id, in the order given. A row
 * pruned or deleted since it was listed comes back without one. */
export async function hydrateVideoEventSnapshots(events: readonly VideoEvent[]): Promise<VideoEvent[]> {
  if (!events.length) return [];
  const db = await getDatabase();
  if (!db) return events.map((event) => ({ ...event, snapshot: null }));
  const ids = [...new Set(events.map((event) => event.id))];
  try {
    const hydrated = new Map<string, VideoEvent>();
    for (let start = 0; start < ids.length; start += HYDRATE_CHUNK) {
      const chunk = ids.slice(start, start + HYDRATE_CHUNK);
      const rows = (await db.execute({
        sql: `SELECT ${eventColumns('snapshot')} FROM video_events
          WHERE snapshot IS NOT NULL AND id IN (${chunk.map(() => '?').join(', ')})`,
        args: chunk,
      })).rows as VideoEventRow[];
      // A dedup merge can replace the image between ranking and hydration.
      // Return its matching metadata from the same row read, never a new frame
      // paired with an old label/attributes.
      for (const row of rows) hydrated.set(row.id, mapEvent(row));
    }
    return events.map((event) => hydrated.get(event.id) ?? { ...event, snapshot: null });
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return events.map((event) => ({ ...event, snapshot: null }));
  }
}

export async function queryVideoEvents(
  filters: VideoEventFilters = {},
  options: VideoEventQueryOptions = {},
): Promise<VideoEvent[]> {
  const db = await getDatabase();
  if (!db) return [];
  const clauses: string[] = [];
  const values: DatabaseValue[] = [];
  if (filters.cameraId) { clauses.push('camera_id = ?'); values.push(filters.cameraId); }
  if (filters.objectType) { clauses.push('object_type = ? COLLATE NOCASE'); values.push(filters.objectType); }
  if (filters.startTime) { clauses.push('occurred_at >= ?'); values.push(filters.startTime); }
  if (filters.endTime) { clauses.push('occurred_at <= ?'); values.push(filters.endTime); }
  for (const [key, value] of Object.entries(filters.attributes || {})) {
    clauses.push('LOWER(CAST(json_extract(attributes, ?) AS TEXT)) = LOWER(?)');
    values.push(`$.${key}`, String(value));
  }
  if (filters.count) { clauses.push(`CAST(json_extract(attributes, '$.count') AS INTEGER) = ?`); values.push(filters.count); }
  const limit = Math.min(Math.max(filters.limit || 100, 1), 500);
  let events: VideoEvent[];
  try {
    const rows = (await db.execute({
      sql: `SELECT ${eventColumns('NULL AS snapshot')} FROM video_events ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
        ORDER BY occurred_at DESC LIMIT ?`,
      args: [...values, filters.zoneOrCamera ? 500 : limit],
    })).rows as VideoEventRow[];
    events = rows.map(mapEvent);
    if (filters.zoneOrCamera) {
      const location = foldVietnamese(filters.zoneOrCamera);
      events = events.filter((event) => foldVietnamese(`${event.zone} ${event.cameraName}`).includes(location)).slice(0, limit);
    }
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return [];
  }
  return options.snapshots === false ? events : hydrateVideoEventSnapshots(events);
}

export async function insertSearchHistory(query: string, parsedQuery: unknown, resultCount: number): Promise<SearchHistoryRecord | null> {
  const db = await getDatabase();
  if (!db) return null;
  const record = { id: crypto.randomUUID(), query, parsedQuery, resultCount, createdAt: new Date().toISOString() };
  try {
    await db.batch([
      {
        sql: 'INSERT INTO search_history (id, query, parsed_query, result_count, created_at) VALUES (?, ?, ?, ?, ?)',
        args: [record.id, record.query, JSON.stringify(record.parsedQuery), record.resultCount, record.createdAt],
      },
      {
        // Unbounded too: every query anyone ever typed was kept.
        sql: `DELETE FROM search_history WHERE id IN (
          SELECT id FROM search_history ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
        )`,
        args: [getSearchHistoryLimit()],
      },
    ]);
    return record;
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return null;
  }
}

export async function listSearchHistory(limit = 20): Promise<SearchHistoryRecord[]> {
  const db = await getDatabase();
  if (!db) return [];
  try {
    const rows = (await db.execute({
      // Same tiebreaker as the statement that prunes this table: without it the
      // rows kept and the rows shown can disagree when timestamps collide, which
      // they do whenever two searches land in the same millisecond.
      sql: 'SELECT * FROM search_history ORDER BY created_at DESC, rowid DESC LIMIT ?',
      args: [Math.min(Math.max(limit, 1), 100)],
    })).rows as SearchHistoryRow[];
    return rows.map((row) => ({ id: row.id, query: row.query, parsedQuery: JSON.parse(row.parsed_query), resultCount: row.result_count, createdAt: row.created_at }));
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return [];
  }
}

/** Test-only lifecycle hook; production code keeps one lazy process-level connection. */
export async function closeVideoEventStoreForTests() {
  if (databasePromise) await databasePromise.catch(() => null);
  database?.close();
  database = undefined;
  databasePromise = undefined;
  unsourcedInsertQueues.clear();
  warned = false;
}
