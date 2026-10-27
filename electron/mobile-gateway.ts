import { randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer, type Server } from 'node:https';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import ffmpegStatic from 'ffmpeg-static';
import { listCameras, readCameras, type StoredCamera } from './store';
import { ptzService, type PtzAmount } from './ptz';
import { parseMobileVoiceIntent, type MobileIntent } from './mobile-voice-intent';
import { MobileCommandConflict, MobileCommandGuard } from './mobile-command-guard';
import { redactCredentials } from './stream-sessions';
import { TRANSCODE_VIDEO_ARGS } from './rtsp';
import { cameraSecrets, FFMPEG_INPUT_PROTOCOL_ARGS } from './camera-url';
import { MobileViewRegistry, type MobileView } from './mobile-views';

type View = MobileView<ChildProcessWithoutNullStreams>;
// FFmpeg may still be closing its current segment. A short delay prevents
// retaining recordings while allowing its file handles to close on Windows.
const views = new MobileViewRegistry<ChildProcessWithoutNullStreams>((directory) => {
  setTimeout(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }), 1000).unref();
});
const executions = new MobileCommandGuard<{ ok: boolean; error?: string; intent: MobileIntent; transcript: string }>();
const lastMove = new Map<string, number>();
let gateway: Server | null = null;
let reaper: ReturnType<typeof setInterval> | null = null;

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(body));
}

function authorized(request: IncomingMessage, token: string) {
  const provided = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{32,})$/)?.[1];
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function allowedCamera(id: string) {
  const allowed = new Set((process.env.VISIONAI_MOBILE_CAMERA_IDS || '').split(',').map((value) => value.trim()).filter(Boolean));
  return allowed.has(id) ? readCameras().find((camera) => camera.id === id) : undefined;
}

function mobilePtzAllowed(id: string) {
  return (process.env.VISIONAI_MOBILE_PTZ_CAMERA_IDS || '').split(',').map((value) => value.trim()).includes(id);
}

function stopView(view: View) {
  views.stop(view);
}

/** Whether a phone may still see this camera. A store that cannot be read
 * answers no: a view is never kept alive on an unknown. */
function cameraStillAllowed(id: string) {
  try {
    return Boolean(allowedCamera(id));
  } catch {
    return false;
  }
}

/** Revoke every phone view of a camera; called when it is deleted. */
export function stopMobileViewsForCamera(cameraId: string) {
  return views.stopCamera(cameraId);
}

function startView(camera: StoredCamera): View {
  const ffmpeg = (ffmpegStatic as unknown as string | null)?.replace('app.asar', 'app.asar.unpacked');
  if (!ffmpeg || !existsSync(ffmpeg)) throw new Error('FFmpeg chưa khả dụng trên máy VisionAI.');
  if (views.size >= 4) throw new Error('Đã đạt giới hạn bốn luồng xem mobile.');
  const directory = mkdtempSync(join(tmpdir(), 'visionai-mobile-'));
  const playlist = join(directory, 'live.m3u8');
  const args = [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-rtsp_transport', 'tcp', '-timeout', '5000000',
    ...FFMPEG_INPUT_PROTOCOL_ARGS, '-i', camera.url, '-an', ...(camera.transcode ? TRANSCODE_VIDEO_ARGS : ['-c:v', 'copy']),
    '-f', 'hls', '-hls_time', '1', '-hls_list_size', '5', '-hls_flags', 'delete_segments+omit_endlist+temp_file',
    '-hls_segment_filename', join(directory, 'segment%06d.ts'), playlist,
  ];
  const process = spawn(ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const token = randomBytes(24).toString('base64url');
  const view: View = { token, cameraId: camera.id, directory, process, expiresAt: Date.now() + 30 * 60_000, lastReadAt: Date.now() };
  views.add(view);
  process.on('exit', () => stopView(view));
  process.on('error', () => stopView(view));
  // Do not log FFmpeg stderr: it can contain an RTSP URL with a password.
  process.stderr.resume();
  process.stdout.resume();
  return view;
}

async function waitForPlaylist(view: View) {
  const file = join(view.directory, 'live.m3u8');
  for (let count = 0; count < 40; count += 1) {
    if (existsSync(file) && statSync(file).size > 0) return;
    if (view.process.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  stopView(view);
  throw new Error('Camera chưa tạo được luồng HLS. Kiểm tra kết nối RTSP và định dạng H.264/H.265.');
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const part of request) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += chunk.length;
    if (size > 2_048) throw new HttpError(413, 'Dữ liệu gửi lên quá lớn.');
    chunks.push(chunk);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'JSON không hợp lệ.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'Dữ liệu không hợp lệ.');
  return parsed as Record<string, unknown>;
}

async function execute(cameraId: string, intent: MobileIntent, amount: PtzAmount) {
  if (intent === 'camera.stop') return ptzService.stopPtz(cameraId);
  if (process.env.VOICE_AI_ENABLED !== 'true') return { ok: false, error: 'VOICE_AI_ENABLED đang tắt.' };
  if (process.env.VOICE_PTZ_ENABLED !== 'true') return { ok: false, error: 'VOICE_PTZ_ENABLED đang tắt.' };
  if (!mobilePtzAllowed(cameraId)) return { ok: false, error: 'Camera chưa được cấp quyền PTZ từ điện thoại.' };
  const now = Date.now();
  if (now - (lastMove.get(cameraId) || 0) < 300) return { ok: false, error: 'Hãy chờ camera hoàn tất lệnh trước.' };
  lastMove.set(cameraId, now);
  // PtzService.move performs the ONVIF capability and safety checks itself.
  // Avoid probing the camera a second time before every spoken movement.
  if (intent === 'camera.pan_left') return ptzService.panLeft(cameraId, amount);
  if (intent === 'camera.pan_right') return ptzService.panRight(cameraId, amount);
  if (intent === 'camera.tilt_up') return ptzService.tiltUp(cameraId, amount);
  if (intent === 'camera.tilt_down') return ptzService.tiltDown(cameraId, amount);
  if (intent === 'camera.zoom_in') return ptzService.zoomIn(cameraId, amount);
  if (intent === 'camera.zoom_out') return ptzService.zoomOut(cameraId, amount);
  if (intent === 'camera.goto_home') return ptzService.gotoHome(cameraId);
  return { ok: false, error: 'Lệnh PTZ không hợp lệ.' };
}

async function handle(request: IncomingMessage, response: ServerResponse, token: string) {
  try {
    // Native clients do not need CORS. Rejecting browser origins limits abuse
    // by unrelated web pages on a phone in the same network.
    if (request.headers.origin) return json(response, 403, { error: 'Browser origin không được phép.' });
    const path = new URL(request.url || '/', 'https://localhost').pathname;
    const hls = path.match(/^\/hls\/([A-Za-z0-9_-]{32})\/(live\.m3u8|segment\d{6}\.ts)$/);
    if (request.method === 'GET' && hls) {
      // Re-checked on every read: a deleted camera stops streaming at once.
      const decision = views.serve(hls[1], Date.now(), cameraStillAllowed);
      if (!decision.ok) return json(response, decision.status, { error: decision.error });
      const { view } = decision;
      const file = join(view.directory, hls[2]);
      if (!existsSync(file)) return json(response, 503, { error: 'Đang chuẩn bị luồng camera.' });
      const type = hls[2].endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
      if (hls[2].endsWith('.m3u8')) {
        const playlist = readFileSync(file);
        response.writeHead(200, { 'Content-Type': type, 'Content-Length': playlist.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        response.end(playlist);
        return;
      }
      response.writeHead(200, { 'Content-Type': type, 'Content-Length': statSync(file).size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      createReadStream(file).on('error', () => response.destroy()).pipe(response);
      return;
    }
    if (!authorized(request, token)) return json(response, 401, { error: 'Mã truy cập không hợp lệ.' });
    if (request.method === 'GET' && path === '/api/cameras') {
      const ids = new Set((process.env.VISIONAI_MOBILE_CAMERA_IDS || '').split(',').map((value) => value.trim()));
      const cameras = listCameras().filter((camera) => ids.has(camera.id)).map(({ id, name, source }) => ({ id, name, source, mobile_ptz_enabled: mobilePtzAllowed(id) }));
      return json(response, 200, { cameras, voice_ai_enabled: process.env.VOICE_AI_ENABLED === 'true', voice_ptz_enabled: process.env.VOICE_PTZ_ENABLED === 'true' });
    }
    const renew = path.match(/^\/api\/views\/([A-Za-z0-9_-]{32})\/renew$/);
    if (request.method === 'POST' && renew) {
      const view = views.get(renew[1]);
      if (view && !cameraStillAllowed(view.cameraId)) stopView(view);
      if (!view || !views.get(view.token)) return json(response, 404, { error: 'Phiên xem không còn tồn tại.' });
      view.expiresAt = Date.now() + 30 * 60_000;
      view.lastReadAt = Date.now();
      return json(response, 200, { expires_at: new Date(view.expiresAt).toISOString() });
    }
    const closeView = path.match(/^\/api\/views\/([A-Za-z0-9_-]{32})$/);
    if (request.method === 'DELETE' && closeView) {
      const view = views.get(closeView[1]);
      if (view) stopView(view);
      return json(response, 200, { ok: true });
    }
    const capabilities = path.match(/^\/api\/cameras\/([0-9a-f-]{36})\/capabilities$/i);
    if (request.method === 'GET' && capabilities) {
      if (!allowedCamera(capabilities[1])) return json(response, 404, { error: 'Camera chưa được phép dùng trên điện thoại.' });
      const camera = allowedCamera(capabilities[1]) as StoredCamera;
      const result = await ptzService.getPtzCapabilities(capabilities[1]);
      return json(response, 200, { ...result, reason: result.reason ? camera.source === 'rtsp'
        ? 'Camera này xem được video nhưng chưa được thêm qua ONVIF nên chưa thể điều khiển PTZ.'
        : redactCredentials(result.reason, cameraSecrets(camera)) : undefined });
    }
    const viewRoute = path.match(/^\/api\/cameras\/([0-9a-f-]{36})\/view$/i);
    if (request.method === 'POST' && viewRoute) {
      const camera = allowedCamera(viewRoute[1]);
      if (!camera) return json(response, 404, { error: 'Camera chưa được phép dùng trên điện thoại.' });
      const view = startView(camera);
      await waitForPlaylist(view);
      return json(response, 200, { url: `/hls/${view.token}/live.m3u8`, expires_at: new Date(view.expiresAt).toISOString() });
    }
    const command = path.match(/^\/api\/cameras\/([0-9a-f-]{36})\/command$/i);
    if (request.method === 'POST' && command) {
      if (!allowedCamera(command[1])) return json(response, 404, { error: 'Camera chưa được phép dùng trên điện thoại.' });
      if (!request.headers['content-type']?.startsWith('application/json')) return json(response, 415, { error: 'Chỉ nhận JSON.' });
      const body = await readBody(request);
      const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
      const id = typeof body.utterance_id === 'string' ? body.utterance_id : '';
      if (!/^[0-9a-f-]{36}$/i.test(id) || !transcript || transcript.length > 500) return json(response, 400, { error: 'Câu lệnh hoặc mã lượt nói không hợp lệ.' });
      const parsed = parseMobileVoiceIntent(transcript);
      if (!parsed) return json(response, 422, { error: 'Chưa nhận ra lệnh PTZ.' });
      const result = await executions.run(id, command[1], async () => {
        const action = await execute(command[1], parsed.intent, parsed.amount || 'medium');
        const camera = allowedCamera(command[1]) as StoredCamera;
        return { ...action,
          error: action.error ? redactCredentials(action.error, cameraSecrets(camera)) : undefined,
          intent: parsed.intent, transcript };
      });
      return json(response, 200, result);
    }
    return json(response, 404, { error: 'Không tìm thấy API.' });
  } catch (error) {
    if (error instanceof HttpError) return json(response, error.status, { error: error.message });
    if (error instanceof MobileCommandConflict) return json(response, 409, { error: error.message });
    return json(response, 500, { error: 'VisionAI không xử lý được yêu cầu.' });
  }
}

export function startMobileGateway() {
  if (process.env.VISIONAI_MOBILE_ENABLED !== 'true') return;
  const token = process.env.VISIONAI_MOBILE_TOKEN || '';
  const cert = process.env.VISIONAI_MOBILE_TLS_CERT || '';
  const key = process.env.VISIONAI_MOBILE_TLS_KEY || '';
  if (!/^[A-Za-z0-9_-]{32,}$/.test(token) || !cert || !key) {
    throw new Error('Mobile gateway cần token mạnh và TLS cert/key.');
  }
  const port = Number(process.env.VISIONAI_MOBILE_PORT || 7443);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('VISIONAI_MOBILE_PORT không hợp lệ.');
  gateway = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (request, response) => { void handle(request, response, token); });
  gateway.requestTimeout = 10_000;
  gateway.on('error', () => { console.warn('[mobile] Không mở được cổng HTTPS. Kiểm tra cổng và chứng chỉ.'); gateway = null; });
  gateway.listen(port, process.env.VISIONAI_MOBILE_BIND || '127.0.0.1');
  reaper = setInterval(() => {
    const now = Date.now();
    views.reap(now, 45_000);
    executions.prune(now);
  }, 10_000);
  reaper.unref();
}

export function stopMobileGateway() {
  gateway?.close();
  gateway = null;
  if (reaper) clearInterval(reaper);
  reaper = null;
  views.stopAll();
}
