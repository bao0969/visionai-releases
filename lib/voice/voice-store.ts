import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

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

type SettingsRow = Omit<VoiceSettings, 'enabled' | 'voice_ptz_enabled'> & { enabled: number; voice_ptz_enabled: number };
let database: Database.Database | null | undefined;
let warned = false;

function getDatabase() {
  if (database !== undefined) return database;
  try {
    const filename = process.env.VISIONAI_VIDEO_EVENTS_DB || path.join(process.cwd(), 'data', 'video-events.db');
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
    database = new Database(filename);
    database.pragma('journal_mode = WAL');
    database.exec(`
      CREATE TABLE IF NOT EXISTS voice_assistant_settings (
        camera_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0,
        activation_mode TEXT NOT NULL DEFAULT 'wake_phrase', wake_phrase TEXT NOT NULL DEFAULT 'ai',
        language TEXT NOT NULL DEFAULT 'vi', stt_provider TEXT NOT NULL DEFAULT 'mock',
        tts_provider TEXT NOT NULL DEFAULT 'mock', voice TEXT NOT NULL DEFAULT '', voice_ptz_enabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS voice_sessions (
        id TEXT PRIMARY KEY, camera_id TEXT NOT NULL, started_at TEXT NOT NULL,
        last_activity_at TEXT NOT NULL, active_camera_id TEXT NOT NULL, context_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE IF NOT EXISTS voice_interactions (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, camera_id TEXT NOT NULL, timestamp TEXT NOT NULL,
        transcript TEXT NOT NULL, intent TEXT NOT NULL, spoken_response TEXT NOT NULL, status TEXT NOT NULL,
        stt_latency_ms REAL, agent_latency_ms REAL, tts_latency_ms REAL, total_latency_ms REAL,
        action_params TEXT, action_result TEXT
      );
    `);
    ensureColumns(database, 'voice_assistant_settings', {
      enabled: 'INTEGER NOT NULL DEFAULT 0', activation_mode: "TEXT NOT NULL DEFAULT 'wake_phrase'",
      wake_phrase: "TEXT NOT NULL DEFAULT 'ai'", language: "TEXT NOT NULL DEFAULT 'vi'",
      stt_provider: "TEXT NOT NULL DEFAULT 'mock'", tts_provider: "TEXT NOT NULL DEFAULT 'mock'",
      voice: "TEXT NOT NULL DEFAULT ''", voice_ptz_enabled: 'INTEGER NOT NULL DEFAULT 0', created_at: "TEXT NOT NULL DEFAULT ''", updated_at: "TEXT NOT NULL DEFAULT ''",
    });
    ensureColumns(database, 'voice_sessions', {
      camera_id: "TEXT NOT NULL DEFAULT ''", started_at: "TEXT NOT NULL DEFAULT ''",
      last_activity_at: "TEXT NOT NULL DEFAULT ''", active_camera_id: "TEXT NOT NULL DEFAULT ''", context_json: "TEXT NOT NULL DEFAULT '{}'",
    });
    ensureColumns(database, 'voice_interactions', {
      session_id: "TEXT NOT NULL DEFAULT ''", camera_id: "TEXT NOT NULL DEFAULT ''", timestamp: "TEXT NOT NULL DEFAULT ''",
      transcript: "TEXT NOT NULL DEFAULT ''", intent: "TEXT NOT NULL DEFAULT ''", spoken_response: "TEXT NOT NULL DEFAULT ''",
      status: "TEXT NOT NULL DEFAULT ''", stt_latency_ms: 'REAL', agent_latency_ms: 'REAL', tts_latency_ms: 'REAL', total_latency_ms: 'REAL',
      action_params: 'TEXT', action_result: 'TEXT',
    });
    database.exec(`
      CREATE INDEX IF NOT EXISTS idx_voice_interactions_camera_time ON voice_interactions(camera_id, timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_voice_interactions_session_time ON voice_interactions(session_id, timestamp DESC);
    `);
  } catch (error) {
    database = null;
    if (!warned) console.warn('[voice] SQLite store unavailable; voice history will not persist.', { error: error instanceof Error ? error.message : String(error) });
    warned = true;
  }
  return database;
}

function ensureColumns(db: Database.Database, table: string, definitions: Record<string, string>) {
  const columns = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
  for (const [name, definition] of Object.entries(definitions)) {
    if (!columns.some((column) => column.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}

function defaults(cameraId: string): VoiceSettings {
  const now = new Date().toISOString();
  return { camera_id: cameraId, enabled: false, activation_mode: 'wake_phrase', wake_phrase: 'ai', language: 'vi',
    stt_provider: process.env.VOICE_STT_PROVIDER || 'mock', tts_provider: process.env.VOICE_TTS_PROVIDER || 'mock',
    voice: '', voice_ptz_enabled: false, created_at: now, updated_at: now };
}

export function getVoiceSettings(cameraId: string): VoiceSettings {
  const db = getDatabase();
  if (!db) return defaults(cameraId);
  const row = db.prepare('SELECT * FROM voice_assistant_settings WHERE camera_id = ?').get(cameraId) as SettingsRow | undefined;
  return row ? { ...row, enabled: Boolean(row.enabled), voice_ptz_enabled: Boolean(row.voice_ptz_enabled) } : defaults(cameraId);
}

export function saveVoiceSettings(cameraId: string, patch: Partial<VoiceSettings>): VoiceSettings {
  const db = getDatabase();
  const current = getVoiceSettings(cameraId);
  const next = { ...current, ...patch, camera_id: cameraId, created_at: current.created_at, updated_at: new Date().toISOString() };
  if (!db) return next;
  db.prepare(`INSERT INTO voice_assistant_settings
    (camera_id, enabled, activation_mode, wake_phrase, language, stt_provider, tts_provider, voice, voice_ptz_enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(camera_id) DO UPDATE SET enabled=excluded.enabled, activation_mode=excluded.activation_mode,
      wake_phrase=excluded.wake_phrase, language=excluded.language, stt_provider=excluded.stt_provider,
      tts_provider=excluded.tts_provider, voice=excluded.voice, voice_ptz_enabled=excluded.voice_ptz_enabled, updated_at=excluded.updated_at`)
    .run(cameraId, Number(next.enabled), next.activation_mode, next.wake_phrase, next.language, next.stt_provider, next.tts_provider, next.voice, Number(next.voice_ptz_enabled), next.created_at, next.updated_at);
  return next;
}

export function upsertVoiceSession(input: { id: string; cameraId: string; startedAt: string; lastActivityAt: string; activeCameraId: string; context: unknown }) {
  getDatabase()?.prepare(`INSERT INTO voice_sessions (id, camera_id, started_at, last_activity_at, active_camera_id, context_json)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET camera_id=excluded.camera_id,
    last_activity_at=excluded.last_activity_at, active_camera_id=excluded.active_camera_id, context_json=excluded.context_json`)
    .run(input.id, input.cameraId, input.startedAt, input.lastActivityAt, input.activeCameraId, JSON.stringify(input.context));
}

export function insertVoiceInteraction(input: Omit<VoiceInteraction, 'id' | 'timestamp'> & Partial<Pick<VoiceInteraction, 'id' | 'timestamp'>>) {
  const interaction: VoiceInteraction = { ...input, id: input.id || crypto.randomUUID(), timestamp: input.timestamp || new Date().toISOString() };
  getDatabase()?.prepare(`INSERT INTO voice_interactions (id, session_id, camera_id, timestamp, transcript, intent, spoken_response,
    status, stt_latency_ms, agent_latency_ms, tts_latency_ms, total_latency_ms, action_params, action_result) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(interaction.id, interaction.session_id, interaction.camera_id, interaction.timestamp, interaction.transcript, interaction.intent,
      interaction.spoken_response, interaction.status, interaction.stt_latency_ms, interaction.agent_latency_ms,
      interaction.tts_latency_ms, interaction.total_latency_ms, interaction.action_params, interaction.action_result);
  return interaction;
}

export function updateVoiceInteractionResult(id: string, input: { status: 'completed' | 'failed'; actionResult: string; totalLatencyMs: number }) {
  getDatabase()?.prepare('UPDATE voice_interactions SET status = ?, action_result = ?, total_latency_ms = ? WHERE id = ?')
    .run(input.status, input.actionResult, input.totalLatencyMs, id);
}

export function getLastVoiceInteraction(cameraId: string): VoiceInteraction | null {
  return (getDatabase()?.prepare('SELECT * FROM voice_interactions WHERE camera_id = ? ORDER BY timestamp DESC LIMIT 1').get(cameraId) as VoiceInteraction | undefined) || null;
}

export function closeVoiceStoreForTests() { database?.close(); database = undefined; warned = false; }
