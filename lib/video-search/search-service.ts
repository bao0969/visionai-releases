import { hydrateVideoEventSnapshots, insertSearchHistory, queryVideoEvents, type VideoEvent } from './event-store.ts';
import { parseVideoSearchQuery, type ParsedVideoSearchQuery } from './query-parser.ts';

export type VideoSearchResult = { parsedQuery: ParsedVideoSearchQuery; results: VideoEvent[]; totalResults: number };

function scoreEvent(event: VideoEvent, parsed: ParsedVideoSearchQuery) {
  let score = 0;
  if (parsed.objectType && event.objectType.toLowerCase() === parsed.objectType) score += 10_000;
  for (const [key, value] of Object.entries(parsed.attributes)) {
    if (String(event.attributes[key]).toLowerCase() === String(value).toLowerCase()) score += 1_000;
  }
  if (parsed.zoneOrCamera) {
    const location = `${event.cameraName} ${event.zone}`.toLowerCase();
    if (location.includes(parsed.zoneOrCamera.toLowerCase())) score += 100;
  }
  const ageHours = Math.max(0, (Date.now() - Date.parse(event.occurredAt)) / 3_600_000);
  score += Math.max(0, 10 - Math.min(ageHours, 10));
  score += Math.max(0, Math.min(event.confidence, 1));
  return score;
}

/** `snapshots: false` returns every result with `snapshot: null`, for callers
 * that only count or describe; otherwise only the final results' images are read. */
export type VideoSearchOptions = { cameraId?: string; limit?: number; snapshots?: boolean };

export async function searchVideoEvents(query: string, options: VideoSearchOptions = {}): Promise<VideoSearchResult> {
  const startedAt = performance.now();
  const safeQuery = typeof query === 'string' ? query : '';
  const parsedQuery = parseVideoSearchQuery(safeQuery);
  const limit = Math.min(Math.max(options.limit || 50, 1), 100);
  try {
    // Ranked on metadata: the candidate pool is up to 500 rows, the answer at most 100.
    const ranked = (await queryVideoEvents({ ...parsedQuery, cameraId: options.cameraId, limit: Math.max(limit, 100) }, { snapshots: false }))
      .sort((left, right) => scoreEvent(right, parsedQuery) - scoreEvent(left, parsedQuery))
      .slice(0, limit);
    const results = options.snapshots === false ? ranked : await hydrateVideoEventSnapshots(ranked);
    await insertSearchHistory(safeQuery, parsedQuery, results.length);
    console.info('[video-search] search completed', {
      conditions: { hasCameraFilter: Boolean(options.cameraId), limit, hasTimeRange: Boolean(parsedQuery.startTime || parsedQuery.endTime) },
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      resultCount: results.length,
    });
    return { parsedQuery, results, totalResults: results.length };
  } catch (error) {
    console.info('[video-search] search failed', {
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      resultCount: 0, error: error instanceof Error ? error.message : String(error),
    });
    try { await insertSearchHistory(safeQuery, parsedQuery, 0); }
    catch { /* Preserve the original remote failure below. */ }
    throw error;
  }
}

export async function search_video(input: {
  query: string; camera_id?: string; start_time?: string; end_time?: string; limit?: number; snapshots?: boolean;
}) {
  const result = await searchVideoEvents(input.query, { cameraId: input.camera_id, limit: input.limit, snapshots: false });
  const withinRange = (event: VideoEvent) => (
    (!input.start_time || event.occurredAt >= input.start_time)
    && (!input.end_time || event.occurredAt <= input.end_time)
  );
  const filtered = result.results.filter(withinRange);
  const results = input.snapshots === false ? filtered : (await hydrateVideoEventSnapshots(filtered)).filter(withinRange);
  return {
    ...result,
    results,
    totalResults: results.length,
  };
}
