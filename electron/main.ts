import { app, BrowserWindow, ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import ffmpegStatic from 'ffmpeg-static';
import {
  addCamera,
  deleteCamera,
  listCameras,
  readCameras,
  type CameraInput,
} from './store';
import { discoverOnvif, resolveOnvifStream, type OnvifCameraInput } from './onvif-adapter';
import { startStream, stopAllStreams, stopStream, testStream } from './rtsp';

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

function registerHandlers() {
  ipcMain.handle('cameras:list', (event) => {
    requireTrusted(event);
    return listCameras();
  });
  ipcMain.handle('cameras:add', async (event, input: CameraInput) => {
    requireTrusted(event);
    if (!input || typeof input.url !== 'string') throw new Error('Thông tin camera không hợp lệ.');
    return addCheckedCamera(input);
  });
  ipcMain.handle('cameras:delete', (event, id: string) => {
    requireTrusted(event);
    if (typeof id !== 'string' || !id) throw new Error('Mã camera không hợp lệ.');
    stopStream(id);
    return deleteCamera(id);
  });
  ipcMain.handle('onvif:discover', async (event) => {
    requireTrusted(event);
    return discoverOnvif();
  });
  ipcMain.handle('onvif:add', async (event, input: OnvifCameraInput) => {
    requireTrusted(event);
    if (!input || typeof input.discoveryId !== 'string') throw new Error('Camera ONVIF không hợp lệ.');
    const resolved = await resolveOnvifStream(input);
    return addCheckedCamera({ ...resolved, source: 'onvif' });
  });
  ipcMain.handle('camera:test', async (event, id: string) => {
    requireTrusted(event);
    const camera = readCameras().find((item) => item.id === id);
    if (!camera) throw new Error('Không tìm thấy camera đã chọn.');
    return testStream(camera.url);
  });
  ipcMain.handle('camera:start', (event, id: string) => {
    requireTrusted(event);
    const camera = readCameras().find((item) => item.id === id);
    if (!camera) return { ok: false, error: 'Không tìm thấy camera đã chọn.' };
    try {
      startStream(camera.id, camera.url, camera.transcode, event.sender);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Không mở được camera.' };
    }
  });
  ipcMain.handle('camera:stop', (event, id: string) => {
    requireTrusted(event);
    stopStream(id);
  });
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
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow();
    });
  });

  app.on('window-all-closed', () => {
    stopAllStreams();
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', stopAllStreams);
}
