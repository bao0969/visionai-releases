/**
 * Voice-assistant settings, sessions and interaction history.
 *
 * Now on the shared database adapter (lib/db/adapter.ts) rather than its own
 * `better-sqlite3` handle. The old version opened a local SQLite file directly,
 * which works on a desktop and silently does not work where the rest of the app
 * already went: on Vercel the filesystem is ephemeral and effectively read-only
 * outside /tmp, so every write either failed or vanished between invocations —
 * while alert history and video search, on the adapter, persisted to Turso.
 *
 * Local data needs no copying. The adapter's local mode opens the same
 * `VISIONAI_VIDEO_EVENTS_DB` file these tables already lived in, and every
 * statement below is `IF NOT EXISTS` / idempotent, so an existing desktop
 * install keeps its rows and a Turso deployment creates them on first use.
 * `migrateVoiceStore` makes that explicit and is covered by tests.
 *
 * The API is async because the adapter is: a remote database cannot be read
 * synchronously, and pretending otherwise is what produced the problem.
 */
import path from 'node:path';
import { createDatabaseAdapter, type DatabaseAdapter, type DatabaseRow } from '../db/adapter.ts';
import { addColumnIfMissing } from '../db/migrate.ts';

export type VoiceSettings = {
  camera_id: string; enabled: boolean; activation_mode: 'disabled' | 'wake_phrase' | 'push_to_talk';
  wake_phrase: string; language: string; stt_provider: string; tts_provider: string; voice: string;
  voice_ptz_enabled: boolean;
  created_at: string; updated_at: string;
};
export type VoiceInteraction = {
  id: string; session_id: string; camera_id: string; timestamp: string; transcript: string; intent: string;
  spoken_response: string; status: string; stt_latency_ms: number | null; agent_latency_ms: number | null;
  tts_latency_ms: number | null; total_latency_ms: number | null;
  action_params: string | null; action_result: string | null;
};

let database: DatabaseAdapter | null | undefined;
let databasePromise: Promise<DatabaseAdapter | null> | undefined;
let warned = false;

const SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS voice_assistant_settings (
    camera_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0,
    activation_mode TEXT NOT NULL DEFAULT 'wake_phrase', wake_phrase TEXT NOT NULL DEFAULT 'ai',
    language TEXT NOT NULL DEFAULT 'vi', stt_provider TEXT NOT NULL DEFAULT 'mock',
    tts_provider TEXT NOT NULL DEFAULT 'mock', voice TEXT NOT NULL DEFAULT '', voice_ptz_enabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS voice_sessions (
    id TEXT PRIMARY KEY, camera_id TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL DEFAULT '',
    last_activity_at TEXT NOT NULL DEFAULT '', active_camera_id TEXT NOT NULL DEFAULT '',
    context_json TEXT NOT NULL DEFAULT '{}'
  )`,
  `CREATE TABLE IF NOT EXISTS voice_interactions (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL DEFAULT '', camera_id TEXT NOT NULL DEFAULT '',
    timestamp TEXT NOT NULL DEFAULT '', transcript TEXT NOT NULL DEFAULT '', intent TEXT NOT NULL DEFAULT '',
    spoken_response TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '',
    stt_latency_ms REAL, agent_latency_ms REAL, tts_latency_ms REAL, total_latency_ms REAL,
    action_params TEXT, action_result TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_voice_interactions_camera_time ON voice_interactions(camera_id, timestamp DESC)',
  'CREATE INDEX IF NOT EXISTS idx_voice_interactions_session_time ON voice_interactions(session_id, timestamp DESC)',
];

/** Every column these tables should have, so an install created by an older
 * release — or a partial table left behind by one — is brought up to date.
 *
 * CREATE TABLE IF NOT EXISTS does nothing to a table that already exists with
 * fewer columns, which is the exact state an upgrade lands in. Each definition
 * carries a default because existing rows must stay readable. */
const REQUIRED_COLUMNS: ReadonlyArray<{ table: string; column: string; definition: string }> = [
  { table: 'voice_assistant_settings', column: 'enabled', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'voice_assistant_settings', column: 'activation_mode', definition: "TEXT NOT NULL DEFAULT 'wake_phrase'" },
  { table: 'voice_assistant_settings', column: 'wake_phrase', definition: "TEXT NOT NULL DEFAULT 'ai'" },
  { table: 'voice_assistant_settings', column: 'language', definition: "TEXT NOT NULL DEFAULT 'vi'" },
  { table: 'voice_assistant_settings', column: 'stt_provider', definition: "TEXT NOT NULL DEFAULT 'mock'" },
  { table: 'voice_assistant_settings', column: 'tts_provider', definition: "TEXT NOT NULL DEFAULT 'mock'" },
  { table: 'voice_assistant_settings', column: 'voice', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_assistant_settings', column: 'voice_ptz_enabled', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'voice_assistant_settings', column: 'created_at', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_assistant_settings', column: 'updated_at', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_sessions', column: 'camera_id', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_sessions', column: 'started_at', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_sessions', column: 'last_activity_at', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_sessions', column: 'active_camera_id', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_sessions', column: 'context_json', definition: "TEXT NOT NULL DEFAULT '{}'" },
  { table: 'voice_interactions', column: 'session_id', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_interactions', column: 'camera_id', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_interactions', column: 'timestamp', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_interactions', column: 'transcript', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_interactions', column: 'intent', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_interactions', column: 'spoken_response', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_interactions', column: 'status', definition: "TEXT NOT NULL DEFAULT ''" },
  { table: 'voice_interactions', column: 'stt_latency_ms', definition: 'REAL' },
  { table: 'voice_interactions', column: 'agent_latency_ms', definition: 'REAL' },
  { table: 'voice_interactions', column: 'tts_latency_ms', definition: 'REAL' },
  { table: 'voice_interactions', column: 'total_latency_ms', definition: 'REAL' },
  { table: 'voice_interactions', column: 'action_params', definition: 'TEXT' },
  { table: 'voice_interactions', column: 'action_result', definition: 'TEXT' },
];

/**
 * A deployment (Vercel, or any Turso configuration) must not acknowledge a
 * settings change it did not store: turning Voice PTZ off and being told "off"
 * while the stored value stays on is a permission that silently remains. Only a
 * local desktop/dev store may keep working without persistence.
 */
export class VoiceStoreUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('Kho cài đặt giọng nói tạm thời không sẵn sàng; thay đổi chưa được lưu.', options);
    this.name = 'VoiceStoreUnavailableError';
  }
}

function persistenceRequired() {
  // Either Turso variable: half a configuration makes the adapter refuse to
  // start, which must not fall back to acknowledging unsaved changes.
  return process.env.VERCEL === '1' || Boolean(process.env.TURSO_DATABASE_URL?.trim())
    || Boolean(process.env.TURSO_AUTH_TOKEN?.trim());
}

function warnUnavailable(error: unknown) {
  if (warned) return;
  warned = true;
  console.warn('[voice] Voice store unavailable; settings and history will not persist.', {
    error: error instanceof Error ? error.message : String(error),
  });
}

/** Create the tables and add any column an older install is missing.
 *
 * Separate and exported so the migration is a thing that can be run and tested on
 * its own rather than a side effect of the first query. */
export async function migrateVoiceStore(adapter: DatabaseAdapter): Promise<void> {
  await adapter.batch(SCHEMA.map((sql) => ({ sql })));
  for (const { table, column, definition } of REQUIRED_COLUMNS) {
    // This used to be an ALTER inside `try { } catch { }`. Race-proof, and
    // blind: a missing table, a permission error and a lost connection all read
    // as "already present", after which the store queries a column it never
    // got. addColumnIfMissing() re-reads the schema to tell a peer that won the
    // race from an error that is real.
    await addColumnIfMissing(adapter, table, column, definition);
  }
}

async function getDatabase(): Promise<DatabaseAdapter | null> {
  if (databasePromise) return databasePromise;
  databasePromise = (async () => {
    // Same file the video-search store uses, so an existing desktop install keeps
    // its voice rows without any copying.
    const filename = process.env.VISIONAI_VIDEO_EVENTS_DB || path.join(process.cwd(), 'data', 'video-events.db');
    try {
      database = createDatabaseAdapter({ localFilename: filename });
      await migrateVoiceStore(database);
    } catch (error) {
      database?.close();
      database = null;
      warnUnavailable(error);
      // A deployment retries on the next call instead of running without its
      // store until the instance is recycled.
      if (persistenceRequired()) databasePromise = undefined;
    }
    return database ?? null;
  })();
  return databasePromise;
}

function defaults(cameraId: string): VoiceSettings {
  const now = new Date().toISOString();
  return { camera_id: cameraId, enabled: false, activation_mode: 'wake_phrase', wake_phrase: 'ai', language: 'vi',
    stt_provider: process.env.VOICE_STT_PROVIDER || 'mock', tts_provider: process.env.VOICE_TTS_PROVIDER || 'mock',
    voice: '', voice_ptz_enabled: false, created_at: now, updated_at: now };
}

function toSettings(row: DatabaseRow): VoiceSettings {
  return {
    camera_id: String(row.camera_id),
    enabled: Boolean(row.enabled),
    activation_mode: String(row.activation_mode) as VoiceSettings['activation_mode'],
    wake_phrase: String(row.wake_phrase),
    language: String(row.language),
    stt_provider: String(row.stt_provider),
    tts_provider: String(row.tts_provider),
    voice: String(row.voice ?? ''),
    voice_ptz_enabled: Boolean(row.voice_ptz_enabled),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function toInteraction(row: DatabaseRow): VoiceInteraction {
  const numberOrNull = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  const textOrNull = (value: unknown) => (value === null || value === undefined ? null : String(value));
  return {
    id: String(row.id),
    session_id: String(row.session_id),
    camera_id: String(row.camera_id),
    timestamp: String(row.timestamp),
    transcript: String(row.transcript),
    intent: String(row.intent),
    spoken_response: String(row.spoken_response),
    status: String(row.status),
    stt_latency_ms: numberOrNull(row.stt_latency_ms),
    agent_latency_ms: numberOrNull(row.agent_latency_ms),
    tts_latency_ms: numberOrNull(row.tts_latency_ms),
    total_latency_ms: numberOrNull(row.total_latency_ms),
    action_params: textOrNull(row.action_params),
    action_result: textOrNull(row.action_result),
  };
}

export async function getVoiceSettings(cameraId: string): Promise<VoiceSettings> {
  const db = await getDatabase();
  if (!db) return defaults(cameraId);
  try {
    const result = await db.execute({
      sql: 'SELECT * FROM voice_assistant_settings WHERE camera_id = ?',
      args: [cameraId],
    });
    const row = result.rows[0];
    return row ? toSettings(row) : defaults(cameraId);
  } catch (error) {
    warnUnavailable(error);
    return defaults(cameraId);
  }
}

export async function saveVoiceSettings(cameraId: string, patch: Partial<VoiceSettings>): Promise<VoiceSettings> {
  const db = await getDatabase();
  if (!db && persistenceRequired()) throw new VoiceStoreUnavailableError();
  let current: VoiceSettings;
  try {
    const row = db ? (await db.execute({ sql: 'SELECT * FROM voice_assistant_settings WHERE camera_id = ?', args: [cameraId] })).rows[0] : undefined;
    current = row ? toSettings(row) : defaults(cameraId);
  } catch (error) {
    // Defaults merged with the patch would overwrite the stored settings.
    if (persistenceRequired()) throw new VoiceStoreUnavailableError({ cause: error });
    warnUnavailable(error);
    current = defaults(cameraId);
  }
  const next = { ...current, ...patch, camera_id: cameraId, created_at: current.created_at, updated_at: new Date().toISOString() };
  if (!db) return next;
  try {
    await db.execute({
      sql: `INSERT INTO voice_assistant_settings
        (camera_id, enabled, activation_mode, wake_phrase, language, stt_provider, tts_provider, voice, voice_ptz_enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(camera_id) DO UPDATE SET enabled=excluded.enabled, activation_mode=excluded.activation_mode,
          wake_phrase=excluded.wake_phrase, language=excluded.language, stt_provider=excluded.stt_provider,
          tts_provider=excluded.tts_provider, voice=excluded.voice, voice_ptz_enabled=excluded.voice_ptz_enabled,
          updated_at=excluded.updated_at`,
      args: [cameraId, Number(next.enabled), next.activation_mode, next.wake_phrase, next.language,
        next.stt_provider, next.tts_provider, next.voice, Number(next.voice_ptz_enabled), next.created_at, next.updated_at],
    });
  } catch (error) {
    if (persistenceRequired()) throw new VoiceStoreUnavailableError({ cause: error });
    warnUnavailable(error);
  }
  return next;
}

export async function upsertVoiceSession(input: {
  id: string; cameraId: string; startedAt: string; lastActivityAt: string; activeCameraId: string; context: unknown;
}): Promise<void> {
  const db = await getDatabase();
  if (!db) return;
  try {
    await db.execute({
      sql: `INSERT INTO voice_sessions (id, camera_id, started_at, last_activity_at, active_camera_id, context_json)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET camera_id=excluded.camera_id,
        last_activity_at=excluded.last_activity_at, active_camera_id=excluded.active_camera_id,
        context_json=excluded.context_json`,
      args: [input.id, input.cameraId, input.startedAt, input.lastActivityAt, input.activeCameraId,
        JSON.stringify(input.context)],
    });
  } catch (error) {
    warnUnavailable(error);
  }
}

export async function insertVoiceInteraction(
  input: Omit<VoiceInteraction, 'id' | 'timestamp'> & Partial<Pick<VoiceInteraction, 'id' | 'timestamp'>>,
): Promise<VoiceInteraction> {
  const interaction: VoiceInteraction = {
    ...input,
    id: input.id || crypto.randomUUID(),
    timestamp: input.timestamp || new Date().toISOString(),
  };
  const db = await getDatabase();
  if (!db) return interaction;
  try {
    await db.execute({
      sql: `INSERT INTO voice_interactions (id, session_id, camera_id, timestamp, transcript, intent, spoken_response,
        status, stt_latency_ms, agent_latency_ms, tts_latency_ms, total_latency_ms, action_params, action_result)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [interaction.id, interaction.session_id, interaction.camera_id, interaction.timestamp,
        interaction.transcript, interaction.intent, interaction.spoken_response, interaction.status,
        interaction.stt_latency_ms, interaction.agent_latency_ms, interaction.tts_latency_ms,
        interaction.total_latency_ms, interaction.action_params, interaction.action_result],
    });
  } catch (error) {
    warnUnavailable(error);
  }
  return interaction;
}

export async function updateVoiceInteractionResult(
  id: string,
  input: { status: 'completed' | 'failed'; actionResult: string; totalLatencyMs: number },
): Promise<void> {
  const db = await getDatabase();
  if (!db) return;
  try {
    await db.execute({
      sql: 'UPDATE voice_interactions SET status = ?, action_result = ?, total_latency_ms = ? WHERE id = ?',
      args: [input.status, input.actionResult, input.totalLatencyMs, id],
    });
  } catch (error) {
    warnUnavailable(error);
  }
}

export async function getLastVoiceInteraction(cameraId: string): Promise<VoiceInteraction | null> {
  const db = await getDatabase();
  if (!db) return null;
  try {
    const result = await db.execute({
      sql: 'SELECT * FROM voice_interactions WHERE camera_id = ? ORDER BY timestamp DESC LIMIT 1',
      args: [cameraId],
    });
    const row = result.rows[0];
    return row ? toInteraction(row) : null;
  } catch (error) {
    warnUnavailable(error);
    return null;
  }
}

export function closeVoiceStoreForTests() {
  database?.close();
  database = undefined;
  databasePromise = undefined;
  warned = false;
}
