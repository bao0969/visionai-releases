import { queryVideoEvents } from '../video-search/event-store.ts';
import { parseVideoSearchQuery } from '../video-search/query-parser.ts';
import { search_video } from '../video-search/search-service.ts';
import { foldVietnamese } from './activation.ts';
import type { VoiceAgentResponse } from './types.ts';
import { voiceSessionStore, type VoiceSessionStore } from './voice-session.ts';
import { parseVoicePtzIntent } from './voice-camera-action.ts';

export class VoiceAgentService {
  private readonly sessions: VoiceSessionStore;
  constructor(sessions: VoiceSessionStore = voiceSessionStore) { this.sessions = sessions; }

  async handle(transcript: string, context: { cameraId: string; sessionId?: string }): Promise<VoiceAgentResponse> {
    const clean = transcript.trim();
    const session = this.sessions.getOrCreate(context.sessionId, context.cameraId);
    const folded = foldVietnamese(clean);
    const cameraAction = parseVoicePtzIntent(clean);
    if (cameraAction.intent) {
      const spoken = cameraAction.intent === 'camera.stop' ? 'Đang yêu cầu dừng camera.' : 'Đã nhận lệnh điều khiển camera.';
      return { spoken_response: spoken, display_response: `${spoken} Ứng dụng desktop sẽ kiểm tra quyền và capability ONVIF trước khi di chuyển.`,
        data: { session_id: session.id }, intent: cameraAction.intent,
        camera_action: { intent: cameraAction.intent, ...(cameraAction.amount ? { amount: cameraAction.amount } : {}), ...(cameraAction.presetQuery ? { presetQuery: cameraAction.presetQuery } : {}) } };
    }
    const followUpQuery = this.sessions.resolveFollowUp(session, clean);
    if (followUpQuery) {
      const result = await search_video({ query: followUpQuery, camera_id: session.activeCameraId, limit: 1 });
      const latest = result.results[0];
      const spoken = latest ? `Lần gần nhất là ${formatTime(latest.occurredAt)}.` : 'Chưa có sự kiện trước đó để đối chiếu.';
      return { spoken_response: spoken, display_response: latest ? `${spoken} ${latest.label} tại ${latest.cameraName || latest.cameraId}.` : spoken,
        data: { session_id: session.id, result: latest || null }, intent: 'follow_up_latest' };
    }
    if (/trang thai|hoat dong|online|camera.*sao/.test(folded)) {
      const latest = (await queryVideoEvents({ cameraId: context.cameraId, limit: 1 }))[0];
      const spoken = latest ? `Camera có sự kiện gần nhất lúc ${formatTime(latest.occurredAt)}.` : 'Chưa có tín hiệu sự kiện để xác định trạng thái camera.';
      return { spoken_response: spoken, display_response: latest ? `${spoken} Đây là hoạt động ingest gần nhất, không phải telemetry uptime.` : `${spoken} Trạng thái chi tiết chưa khả dụng.`,
        data: { session_id: session.id, latest_event: latest || null, live_health_available: false }, intent: 'get_camera_status' };
    }
    if (/bao nhieu|dem|so luong|hien tai|dang co/.test(folded)) {
      // A count needs no images: up to 100 inline snapshots made this answer megabytes.
      const result = await search_video({ query: clean, camera_id: context.cameraId, limit: 100, snapshots: false });
      const spoken = `Tìm thấy ${result.totalResults} sự kiện phù hợp.`;
      this.sessions.update(session, { lastQuery: clean, lastResultSummary: spoken, lastResultTimestamp: result.results[0]?.occurredAt });
      return { spoken_response: spoken, display_response: `${spoken} Số liệu dựa trên các sự kiện nhận diện đã lưu, không phải bộ đếm trực tiếp chưa lưu.`,
        data: { session_id: session.id, total_results: result.totalResults, results: result.results }, intent: 'get_detection_count' };
    }
    if (/tim|xem|luc|hom nay|hom qua|gan nhat|nguoi|xe|dong vat/.test(folded)) {
      const result = await search_video({ query: clean, camera_id: context.cameraId, limit: 20 });
      const spoken = result.totalResults ? `Tìm thấy ${result.totalResults} sự kiện phù hợp.` : 'Không tìm thấy sự kiện phù hợp.';
      this.sessions.update(session, { lastQuery: clean, lastResultSummary: spoken, lastResultTimestamp: result.results[0]?.occurredAt });
      return { spoken_response: spoken, display_response: `${spoken}${result.results[0] ? ` Gần nhất: ${result.results[0].label} lúc ${formatTime(result.results[0].occurredAt)}.` : ''}`,
        data: { session_id: session.id, parsed_query: result.parsedQuery, results: result.results }, intent: 'search_video' };
    }
    // Fallback: if the query-parser or time-parser actually extracted something
    // real (object type, zone/camera, or a resolved time range), treat it as a
    // search request rather than reporting "unrecognized" purely because the
    // fixed keyword list above missed a synonym (e.g. "tối qua", bare "ai").
    const fallbackParsed = parseVideoSearchQuery(clean);
    if (fallbackParsed.objectType || fallbackParsed.zoneOrCamera || fallbackParsed.startTime) {
      const result = await search_video({ query: clean, camera_id: context.cameraId, limit: 20 });
      const spoken = result.totalResults ? `Tìm thấy ${result.totalResults} sự kiện phù hợp.` : 'Không tìm thấy sự kiện phù hợp.';
      this.sessions.update(session, { lastQuery: clean, lastResultSummary: spoken, lastResultTimestamp: result.results[0]?.occurredAt });
      return { spoken_response: spoken, display_response: `${spoken}${result.results[0] ? ` Gần nhất: ${result.results[0].label} lúc ${formatTime(result.results[0].occurredAt)}.` : ''}`,
        data: { session_id: session.id, parsed_query: result.parsedQuery, results: result.results }, intent: 'search_video' };
    }
    return { spoken_response: 'Tôi chỉ hỗ trợ truy vấn camera ở chế độ chỉ đọc.', display_response: 'Yêu cầu chưa được nhận diện. Hãy thử tìm kiếm, đếm sự kiện, tóm tắt hoặc hỏi trạng thái camera.',
      data: { session_id: session.id }, intent: 'unrecognized' };
  }
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}
