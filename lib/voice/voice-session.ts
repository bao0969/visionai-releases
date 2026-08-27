import { upsertVoiceSession } from './voice-store.ts';

export type VoiceConversationContext = { lastQuery?: string; lastResultSummary?: string; lastResultTimestamp?: string };
export type VoiceConversationSession = {
  id: string; cameraId: string; activeCameraId: string; startedAt: number; lastActivityAt: number; context: VoiceConversationContext;
};

export class VoiceSessionStore {
  private readonly sessions = new Map<string, VoiceConversationSession>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly persist: typeof upsertVoiceSession;
  constructor(
    ttlMs = 5 * 60_000,
    now = () => Date.now(),
    persist = upsertVoiceSession,
  ) { this.ttlMs = ttlMs; this.now = now; this.persist = persist; }
  get(id: string) {
    const session = this.sessions.get(id);
    if (!session) return undefined;
    if (this.now() - session.lastActivityAt > this.ttlMs) { this.sessions.delete(id); return undefined; }
    return session;
  }
  getOrCreate(id: string | undefined, cameraId: string) {
    const existing = id ? this.get(id) : undefined;
    if (existing) return existing;
    const now = this.now();
    const session = { id: id || crypto.randomUUID(), cameraId, activeCameraId: cameraId, startedAt: now, lastActivityAt: now, context: {} };
    this.sessions.set(session.id, session);
    return session;
  }
  update(session: VoiceConversationSession, context: Partial<VoiceConversationContext>) {
    session.context = { ...session.context, ...context };
    session.lastActivityAt = this.now();
    this.sessions.set(session.id, session);
    this.persist({ id: session.id, cameraId: session.cameraId, activeCameraId: session.activeCameraId,
      startedAt: new Date(session.startedAt).toISOString(), lastActivityAt: new Date(session.lastActivityAt).toISOString(), context: session.context });
    return session;
  }
  resolveFollowUp(session: VoiceConversationSession, transcript: string) {
    return /lan gan nhat|gan nhat|luc may gio/i.test(fold(transcript)) ? session.context.lastQuery : undefined;
  }
  clear() { this.sessions.clear(); }
}

function fold(value: string) { return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').toLowerCase(); }
export const voiceSessionStore = new VoiceSessionStore();
