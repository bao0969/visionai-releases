import { app, BrowserWindow, ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import ffmpegStatic from 'ffmpeg-static';
import { redactedErrorMessage } from './stream-sessions';
import { describeUpdateFailure, shouldCheckForUpdates } from './updater';
import {
  addCamera,
  deleteCamera,
  listCameras,
  readCameras,
  type CameraInput,
} from './store';
import { discoverOnvif, resolveOnvifStream, type OnvifCameraInput } from './onvif-adapter';
import { startStream, stopAllStreams, stopStream, testStream } from './rtsp';
import { probeRtspAudio } from './audio';
import { ptzService, type PtzAmount } from './ptz';

const DEV_SERVER = process.env.VISIONAI_DEV_SERVER || 'http://localhost:3000';
const PROD_SERVER = process.env.VISIONAI_APP_URL || 'https://visionai-vn.vercel.app';
const isDev = !app.isPackaged;
const APP_URL = isDev ? DEV_SERVER : PROD_SERVER;
const APP_ORIGIN = new URL(APP_URL).origin;

let mainWindow: BrowserWindow | null = null;

function trustedUrl(raw: string | undefined) {
  try {
    return Boolean(raw) && new URL(raw as string).origin === APP_ORIGIN;
  } catch {
    return false;
  }
}

function requireTrusted(event: IpcMainInvokeEvent) {
  if (!trustedUrl(event.senderFrame?.url)) throw new Error('Yêu cầu không đến từ giao diện VisionAI tin cậy.');
}

async function createWindow(show = true) {
  mainWindow = new BrowserWindow({
    show,
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#050912',
    title: 'VisionAI',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (trustedUrl(url)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    const html = encodeURIComponent(`<!doctype html><meta charset="utf-8"><style>body{font:16px system-ui;background:#050912;color:#eef;padding:50px}button{padding:10px 16px}</style><h1>VisionAI chưa kết nối được giao diện</h1><p>${description}</p><p>Kiểm tra Internet rồi mở lại ứng dụng.</p><button onclick="location.href='${APP_URL}'">Thử lại</button>`);
    void mainWindow?.loadURL(`data:text/html;charset=utf-8,${html}`);
  });

  mainWindow.on('closed', () => {
    stopAllStreams();
    mainWindow = null;
  });

  await mainWindow.loadURL(APP_URL);
  return mainWindow;
}

async function addCheckedCamera(input: CameraInput) {
  const test = await testStream(input.url);
  if (!test.ok) throw new Error(`Không kết nối được camera: ${test.error}`);
  return addCamera({ ...input, transcode: Boolean(input.transcode || test.needsTranscode) });
}

/**
 * Every renderer-facing handler, with one guarantee added: a thrown error never
 * carries a camera credential across the boundary.
 *
 * ipcMain.handle serializes a rejection'''s message to the renderer verbatim.
 * Several handlers build that message from text written elsewhere - the ONVIF
 * library, FFmpeg, a Node spawn failure - and all of those quote the URL they
 * were working on, which for a camera is the password. Redacting at the
 * registration point means the next handler added does not have to remember.
 */
function redactedHandle(
  channel: string,
  handler: (event: Parameters<Parameters<typeof ipcMain.handle>[1]>[0], ...args: never[]) => unknown,
) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await handler(event, ...(args as never[]));
    } catch (error) {
      throw new Error(redactedErrorMessage(error, `Thao tác ${channel} thất bại.`));
    }
  });
}

function registerHandlers() {
  redactedHandle('cameras:list', (event) => {
    requireTrusted(event);
    return listCameras();
  });
  redactedHandle('cameras:add', async (event, input: CameraInput) => {
    requireTrusted(event);
    if (!input || typeof input.url !== 'string') throw new Error('Thông tin camera không hợp lệ.');
    return addCheckedCamera(input);
  });
  redactedHandle('cameras:delete', (event, id: string) => {
    requireTrusted(event);
    if (typeof id !== 'string' || !id) throw new Error('Mã camera không hợp lệ.');
    stopStream(id);
    void ptzService.stopPtz(id).catch(() => {});
    return deleteCamera(id);
  });
  redactedHandle('onvif:discover', async (event) => {
    requireTrusted(event);
    return discoverOnvif();
  });
  redactedHandle('onvif:add', async (event, input: OnvifCameraInput) => {
    requireTrusted(event);
    if (!input || typeof input.discoveryId !== 'string') throw new Error('Camera ONVIF không hợp lệ.');
    const resolved = await resolveOnvifStream(input);
    return addCheckedCamera({ ...resolved, source: 'onvif' });
  });
  redactedHandle('camera:test', async (event, id: string) => {
    requireTrusted(event);
    const camera = readCameras().find((item) => item.id === id);
    if (!camera) throw new Error('Không tìm thấy camera đã chọn.');
    return testStream(camera.url);
  });
  redactedHandle('camera:probe-audio', async (event, id: string) => {
    requireTrusted(event);
    const camera = readCameras().find((item) => item.id === id);
    if (!camera) {
      return { camera_id: id, reachable: false, authenticated: false, audio_input_supported: false,
        codec: null, sample_rate: null, channel_count: null, rtsp_audio_available: false,
        talkback_supported: false, talkback_protocol: null, speaker_test: 'unsupported',
        probed_at: new Date().toISOString(), probe_note: 'Không tìm thấy camera trong kho Electron.' };
    }
    return probeRtspAudio(camera.id, camera.url);
  });
  redactedHandle('camera:start', (event, id: string) => {
    requireTrusted(event);
    const camera = readCameras().find((item) => item.id === id);
    if (!camera) return { ok: false, error: 'Không tìm thấy camera đã chọn.' };
    try {
      // The session id lets the renderer drop data and errors that belong to a
      // stream it has already replaced, instead of feeding them to the new one.
      const handle = startStream(camera.id, camera.url, camera.transcode, event.sender);
      return { ok: true, sessionId: handle.sessionId };
    } catch (error) {
      // Not a rejection, so the wrapper above does not see it: this handler
      // reports startup failure in its return value.
      return { ok: false, error: redactedErrorMessage(error, 'Không mở được camera.', [camera.url]) };
    }
  });
  redactedHandle('camera:stop', (event, id: string) => {
    requireTrusted(event);
    stopStream(id);
  });
  redactedHandle('camera:ptz-capabilities', (event, id: string) => {
    requireTrusted(event);
    return ptzService.getPtzCapabilities(validCameraId(id));
  });
  redactedHandle('camera:ptz-pan', (event, input: unknown) => {
    requireTrusted(event);
    const command = validMove(input, ['left', 'right']);
    return command.direction === 'left' ? ptzService.panLeft(command.cameraId, command.amount) : ptzService.panRight(command.cameraId, command.amount);
  });
  redactedHandle('camera:ptz-tilt', (event, input: unknown) => {
    requireTrusted(event);
    const command = validMove(input, ['up', 'down']);
    return command.direction === 'up' ? ptzService.tiltUp(command.cameraId, command.amount) : ptzService.tiltDown(command.cameraId, command.amount);
  });
  redactedHandle('camera:ptz-stop', (event, id: string) => {
    requireTrusted(event);
    return ptzService.stopPtz(validCameraId(id));
  });
  redactedHandle('camera:ptz-zoom', (event, input: unknown) => {
    requireTrusted(event);
    const command = validMove(input, ['in', 'out']);
    return command.direction === 'in' ? ptzService.zoomIn(command.cameraId, command.amount) : ptzService.zoomOut(command.cameraId, command.amount);
  });
  redactedHandle('camera:ptz-preset-list', (event, id: string) => {
    requireTrusted(event);
    return ptzService.getPresets(validCameraId(id));
  });
  redactedHandle('camera:ptz-preset-goto', (event, input: unknown) => {
    requireTrusted(event);
    if (!input || typeof input !== 'object') throw new Error('Preset PTZ không hợp lệ.');
    const value = input as Record<string, unknown>;
    const presetId = typeof value.presetId === 'string' ? value.presetId.trim().slice(0, 200) : '';
    if (!presetId) throw new Error('Preset PTZ không hợp lệ.');
    return ptzService.gotoPreset(validCameraId(value.cameraId), presetId);
  });
  redactedHandle('camera:ptz-home', (event, id: string) => {
    requireTrusted(event);
    return ptzService.gotoHome(validCameraId(id));
  });
}

function validCameraId(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 100) throw new Error('Mã camera không hợp lệ.');
  return value.trim();
}

function validMove(input: unknown, directions: readonly string[]) {
  if (!input || typeof input !== 'object') throw new Error('Lệnh PTZ không hợp lệ.');
  const value = input as Record<string, unknown>;
  const direction = typeof value.direction === 'string' && directions.includes(value.direction) ? value.direction : '';
  const amount = value.amount;
  if (!direction || (amount !== 'small' && amount !== 'medium' && amount !== 'large')) throw new Error('Lệnh PTZ không hợp lệ.');
  return { cameraId: validCameraId(value.cameraId), direction, amount: amount as PtzAmount };
}

function configurePermissions() {
  const allowed = new Set(['media', 'serial']);
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => (
    trustedUrl(requestingOrigin) && allowed.has(permission)
  ));
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    callback(trustedUrl(details.requestingUrl) && allowed.has(permission));
  });
}

/**
 * Ask whether a newer build exists, if asking makes sense at all.
 *
 * Everything here is wrapped and non-fatal on purpose. An update check runs at
 * startup of a system whose job is to watch a camera; it is a convenience, and a
 * convenience must never be the reason the cameras do not come up. The decision
 * of whether to ask lives in ./updater, which is unit-tested; what is left here
 * is the plumbing, which is not testable without a signed published release.
 *
 * Nothing is installed silently. The download is offered, not applied: an
 * operator watching a site should choose the moment their monitoring restarts.
 */
async function checkForUpdates() {
  const decision = shouldCheckForUpdates({
    packaged: app.isPackaged,
    platform: process.platform,
    // electron-builder writes app-update.yml into the packaged resources when
    // the build declared a publish target. No file, nothing to ask.
    hasPublishConfig: existsSync(join(process.resourcesPath || '', 'app-update.yml')),
    disabled: process.env.VISIONAI_DISABLE_UPDATES === '1',
  });
  if (!decision.check) {
    console.log(`[update] ${decision.reason}`);
    return;
  }
  try {
    const { autoUpdater } = await import('electron-updater');
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on('error', (error) => console.warn(`[update] ${describeUpdateFailure(error)}`));
    const result = await autoUpdater.checkForUpdates();
    if (result?.updateInfo?.version) console.log(`[update] có bản ${result.updateInfo.version}.`);
  } catch (error) {
    // Reaching a release server is not part of watching a camera.
    console.warn(`[update] ${describeUpdateFailure(error)}`);
  }
}

function runDoctor() {
  const raw = ffmpegStatic as unknown as string | null;
  const ffmpeg = raw?.replace('app.asar', 'app.asar.unpacked') || '';
  const report = {
    ok: Boolean(ffmpeg && existsSync(ffmpeg)),
    packaged: app.isPackaged,
    appUrl: APP_URL,
    ffmpegBundled: Boolean(ffmpeg && existsSync(ffmpeg)),
    encryptedStorage: process.platform === 'win32',
    cameraCount: listCameras().length,
    updates: shouldCheckForUpdates({
      packaged: app.isPackaged,
      platform: process.platform,
      hasPublishConfig: existsSync(join(process.resourcesPath || '', 'app-update.yml')),
      disabled: process.env.VISIONAI_DISABLE_UPDATES === '1',
    }),
  };
  console.log(JSON.stringify(report));
  app.exit(report.ok ? 0 : 1);
}

async function runUiSmoke() {
  const window = await createWindow(false);
  const result = await window.webContents.executeJavaScript(`(async () => ({
    bridge: Boolean(window.visionai),
    listMethod: typeof window.visionai?.listCameras === 'function',
    cameraCount: window.visionai ? (await window.visionai.listCameras()).length : -1,
    productionUi: document.body.innerText.includes('AI nhận diện chạy trên thiết bị')
      || document.body.innerText.includes('CAMERA CORE · RTSP / ONVIF')
  }))()`);
  const report = { ok: result.bridge && result.listMethod && result.productionUi, ...result };
  console.log(JSON.stringify(report));
  app.exit(report.ok ? 0 : 1);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(async () => {
    if (process.argv.includes('--doctor')) {
      runDoctor();
      return;
    }
    configurePermissions();
    registerHandlers();
    if (process.argv.includes('--smoke-ui')) {
      await runUiSmoke();
      return;
    }
    void createWindow();
    // After the window, never before it: the cameras come up first.
    void checkForUpdates();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow();
    });
  });

  app.on('window-all-closed', () => {
    stopAllStreams();
    ptzService.stopAll();
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => { stopAllStreams(); ptzService.stopAll(); });
}
