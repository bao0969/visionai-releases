import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import ffmpegStatic from 'ffmpeg-static';
import { navigationReplacesDocument, redactCredentials, redactedErrorMessage } from './stream-sessions';
import { validateCameraUrl } from './camera-url';
import {
  describeUpdateFailure,
  shouldCheckForUpdates,
  UPDATE_CHECK_INTERVAL_MS,
  updateCheckDue,
} from './updater';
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
import { startMobileGateway, stopMobileGateway, stopMobileViewsForCamera } from './mobile-gateway';
import { bundledServerPath, LOCAL_SERVER_URL, startLocalServer } from './local-server';
import { pairZalo } from './zalo-pairing';
import { configureMessenger } from './messenger-settings';

const DEV_SERVER = process.env.VISIONAI_DEV_SERVER || 'http://localhost:3000';
const PROD_SERVER = process.env.VISIONAI_APP_URL || 'https://visionai-vn.vercel.app';
const isDev = !app.isPackaged;
const localBundle = !isDev && !process.env.VISIONAI_APP_URL ? bundledServerPath(process.resourcesPath) : null;
const APP_URL = isDev ? DEV_SERVER : localBundle ? LOCAL_SERVER_URL : PROD_SERVER;
const APP_ORIGIN = new URL(APP_URL).origin;

let mainWindow: BrowserWindow | null = null;
let lastUpdateCheckAt = 0;
let updateCheckTimer: ReturnType<typeof setInterval> | null = null;
let checkingForUpdates = false;
let localServer: Awaited<ReturnType<typeof startLocalServer>> | null = null;

if (process.argv.includes('--smoke-ui') && process.env.VISIONAI_SMOKE_USER_DATA) {
  // The smoke harness must never read or mutate an operator's real cameras.
  app.setPath('userData', process.env.VISIONAI_SMOKE_USER_DATA);
}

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
  const window = new BrowserWindow({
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
  mainWindow = window;

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (trustedUrl(url)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });

  // While Windows closes it, the page (webContents) is destroyed before the
  // BrowserWindow, so window.isDestroyed() alone can still say false.
  const windowGone = () => window.isDestroyed() || window.webContents.isDestroyed();

  let fallbackLoad: Promise<void> | null = null;
  const showFallback = (description: string) => {
    // Closing the window while it loads fails the load; a closed window has
    // nothing to show, and loadURL on it throws "Object has been destroyed".
    if (windowGone()) return Promise.resolve();
    if (fallbackLoad) return fallbackLoad;
    const escapedDescription = description
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
    const escapedUrl = APP_URL
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
    const html = encodeURIComponent(`<!doctype html><meta charset="utf-8"><style>body{font:16px system-ui;background:#050912;color:#eef;padding:50px}a{display:inline-block;padding:10px 16px;background:#eef;color:#050912;border-radius:4px}</style><h1>VisionAI chưa kết nối được giao diện</h1><p>${escapedDescription}</p><p>Kiểm tra Internet rồi mở lại ứng dụng.</p><a href="${escapedUrl}">Thử lại</a>`);
    fallbackLoad = window.loadURL(`data:text/html;charset=utf-8,${html}`)
      .catch((error) => {
        if (!window.isDestroyed()) {
          console.warn(`[window] Không tải được trang dự phòng: ${redactedErrorMessage(error, 'Lỗi điều hướng.')}`);
        }
      })
      .finally(() => { fallbackLoad = null; });
    return fallbackLoad;
  };

  window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || url.startsWith('data:')) return;
    void showFallback(description);
  });

  // The page's own stop only runs when React unmounts. A reload, a session
  // expiry's location.replace('/login') or a crashed renderer skip it, and the
  // FFmpeg children kept their camera login and kept sending fragments to a
  // document that no longer listened. One window owns every stream, as in
  // 'closed' below. Phone views are separate consumers and are left alone.
  window.webContents.on('did-start-navigation', (details) => {
    if (navigationReplacesDocument(details)) stopAllStreams();
  });
  window.webContents.on('render-process-gone', () => {
    stopAllStreams();
  });

  window.on('closed', () => {
    // Forget the window first: cleanup that runs from here (and listeners it
    // notifies) must not touch this already destroyed window.
    if (mainWindow === window) mainWindow = null;
    stopAllStreams();
  });

  try {
    await window.loadURL(APP_URL);
  } catch (error) {
    // Closed before the page finished loading: a normal exit, not a startup failure.
    if (windowGone()) return window;
    await (fallbackLoad ?? showFallback(redactedErrorMessage(error, 'Không tải được giao diện.')));
  }
  return window;
}

async function addCheckedCamera(input: CameraInput) {
  // Validate before FFmpeg sees the address. The renderer is a remote page, and
  // FFmpeg opens far more than RTSP: checked only when saving, an `http://` or
  // `file:` address had already been fetched or opened on this machine.
  const url = validateCameraUrl(input.url);
  const test = await testStream(url);
  if (!test.ok) throw new Error(`Không kết nối được camera: ${test.error}`);
  return addCamera({ ...input, url, transcode: Boolean(input.transcode || test.needsTranscode) });
}

/** Text fields of a handler's result that may quote device or library text. */
const RESULT_TEXT_FIELDS = ['error', 'reason', 'probe_note'] as const;

/**
 * Strike credential shapes out of a returned result. Several handlers report
 * failure in their return value (PTZ results, capabilities, audio probes), and
 * a returned value never passes through the rejection redaction below.
 */
function redactedResult(result: unknown) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const fields = result as Record<string, unknown>;
  if (!RESULT_TEXT_FIELDS.some((key) => typeof fields[key] === 'string')) return result;
  const copy: Record<string, unknown> = { ...fields };
  for (const key of RESULT_TEXT_FIELDS) {
    if (typeof copy[key] === 'string') copy[key] = redactCredentials(copy[key] as string);
  }
  return copy;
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
      return redactedResult(await handler(event, ...(args as never[])));
    } catch (error) {
      throw new Error(redactedErrorMessage(error, `Thao tác ${channel} thất bại.`));
    }
  });
}

/**
 * The main window's webContents, or null while it is closing or gone.
 * Reading `.webContents` on a destroyed BrowserWindow throws "Object has been
 * destroyed", so `mainWindow?.webContents` alone is not safe in callbacks.
 */
function liveMainContents() {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return null;
  const contents = window.webContents;
  return contents.isDestroyed() ? null : contents;
}

function registerHandlers() {
  redactedHandle('desktop:open-local-session', async (event) => {
    requireTrusted(event);
    if (!localServer || event.sender !== liveMainContents() || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Phiên này chỉ có trong cửa sổ VisionAI cục bộ.');
    }
    await localServer.openSession(event.sender.session);
  });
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
    // Phone views of this camera too: they otherwise kept streaming, with FFmpeg
    // still logged in, until their 30-minute expiry.
    stopMobileViewsForCamera(id);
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
  session.defaultSession.on('select-serial-port', (event, ports, contents, select) => {
    event.preventDefault();
    const window = mainWindow;
    if (!window || window.isDestroyed() || contents !== window.webContents || !trustedUrl(contents.getURL()) || !ports.length) {
      select('');
      return;
    }
    const buttons = [...ports.map((port) => port.displayName || port.portName), 'Hủy'];
    void dialog.showMessageBox(window, {
      type: 'question',
      title: 'Kết nối ESP32',
      message: 'Chọn cổng USB của thiết bị ESP32',
      buttons,
      cancelId: ports.length,
      defaultId: ports.length,
      noLink: true,
    }).then(({ response }) => {
      select(trustedUrl(contents.isDestroyed() ? undefined : contents.getURL()) ? ports[response]?.portId ?? '' : '');
    }).catch(() => select(''));
  });
}

function updateEnvironment() {
  return {
    packaged: app.isPackaged,
    platform: process.platform,
    // electron-builder writes app-update.yml into the packaged resources when
    // the build declared a publish target. No file, nothing to ask.
    hasPublishConfig: existsSync(join(process.resourcesPath || '', 'app-update.yml')),
    disabled: Boolean(localBundle) || process.env.VISIONAI_DISABLE_UPDATES === '1',
  };
}

/**
 * Ask whether a newer build exists, if asking makes sense at all.
 *
 * This stays non-fatal: reaching GitHub Releases must never be why cameras do
 * not come up. Unlike the previous implementation, a found update is visible to
 * the operator and can actually be downloaded and installed. Neither download
 * nor restart is automatic; both require an explicit button press.
 */
async function checkForUpdates() {
  const decision = shouldCheckForUpdates(updateEnvironment());
  if (!decision.check) {
    console.log(`[update] ${decision.reason}`);
    return;
  }
  const now = Date.now();
  if (!updateCheckDue(lastUpdateCheckAt, now) || checkingForUpdates) return;
  lastUpdateCheckAt = now;
  checkingForUpdates = true;

  let updaterErrorCleanup: (() => void) | null = null;
  try {
    const { autoUpdater } = await import('electron-updater');
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    const onUpdaterError = (error: Error) => console.warn(`[update] ${describeUpdateFailure(error)}`);
    autoUpdater.on('error', onUpdaterError);
    updaterErrorCleanup = () => autoUpdater.removeListener('error', onUpdaterError);
    const result = await autoUpdater.checkForUpdates();
    const version = result?.updateInfo?.version;
    if (!version || version === app.getVersion()) return;

    const window = mainWindow;
    if (!window || window.isDestroyed()) {
      console.log(`[update] có bản ${version}, sẽ hỏi lại khi ứng dụng có cửa sổ.`);
      lastUpdateCheckAt = 0;
      return;
    }

    const offer = await dialog.showMessageBox(window, {
      type: 'info',
      title: 'Có bản VisionAI mới',
      message: `Đã có VisionAI ${version}.`,
      detail: 'Bạn có muốn tải bản cập nhật bây giờ không? Camera vẫn tiếp tục chạy cho đến khi bạn chọn cài và khởi động lại.',
      buttons: ['Tải bản cập nhật', 'Để sau'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (offer.response !== 0) return;

    await autoUpdater.downloadUpdate();
    const install = await dialog.showMessageBox(window, {
      type: 'info',
      title: 'Bản cập nhật đã tải xong',
      message: `VisionAI ${version} đã sẵn sàng.`,
      detail: 'Cài đặt sẽ đóng ứng dụng và khởi động lại. Chọn “Để sau” nếu bạn đang cần tiếp tục giám sát.',
      buttons: ['Cài và khởi động lại', 'Để sau'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (install.response === 0) autoUpdater.quitAndInstall(false, true);
  } catch (error) {
    // Reaching a release server is not part of watching a camera.
    console.warn(`[update] ${describeUpdateFailure(error)}`);
  } finally {
    updaterErrorCleanup?.();
    checkingForUpdates = false;
  }
}

function startUpdateChecks() {
  const decision = shouldCheckForUpdates(updateEnvironment());
  if (!decision.check) {
    console.log(`[update] ${decision.reason}`);
    return;
  }
  void checkForUpdates();
  if (updateCheckTimer) clearInterval(updateCheckTimer);
  updateCheckTimer = setInterval(() => void checkForUpdates(), UPDATE_CHECK_INTERVAL_MS);
}

function stopUpdateChecks() {
  if (!updateCheckTimer) return;
  clearInterval(updateCheckTimer);
  updateCheckTimer = null;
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
    updates: shouldCheckForUpdates(updateEnvironment()),
  };
  console.log(JSON.stringify(report));
  app.exit(report.ok ? 0 : 1);
}

async function runUiSmoke() {
  const window = await createWindow(false);
  const result = await window.webContents.executeJavaScript(`(async () => {
    const packaged = ${Boolean(localBundle)};
    const knownPeople = packaged ? await fetch('/api/known-people', {
      cache: 'no-store', signal: AbortSignal.timeout(5000),
    }).then(async (response) => response.ok && Array.isArray((await response.json()).people)) : false;
    const fallToggle = document.querySelector('#fall-trial-notifications');
    return {
      bridge: Boolean(window.visionai),
      listMethod: typeof window.visionai?.listCameras === 'function',
      cameraCount: window.visionai ? (await window.visionai.listCameras()).length : -1,
      knownPeople,
      fallAlertsOff: fallToggle instanceof HTMLInputElement && !fallToggle.checked,
      rendererLoaded: packaged
        ? knownPeople && Boolean(document.querySelector('#known-people-heading'))
          && fallToggle instanceof HTMLInputElement && !fallToggle.checked
        : document.documentElement.dataset.visionaiSmoke === 'ready',
    };
  })()`);
  const report = { ok: result.bridge && result.listMethod && result.rendererLoaded, ...result };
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
    if (localBundle) {
      const userData = app.getPath('userData');
      const settings = join(userData, 'local-data');
      localServer = await startLocalServer(localBundle, settings, () => {
        dialog.showErrorBox('VisionAI', 'Dịch vụ cục bộ đã dừng. Hãy mở lại VisionAI.');
        app.quit();
      });
      await localServer.openSession(session.defaultSession);
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        {
          label: 'VisionAI',
          submenu: [
            { label: 'Ghép bot Zalo…', click: () => { if (mainWindow) void pairZalo(mainWindow, settings); } },
            { label: 'Thiết lập Messenger…', click: () => { if (mainWindow) void configureMessenger(mainWindow, settings); } },
            { label: 'Mở thư mục cấu hình', click: () => { void shell.openPath(settings); } },
            { type: 'separator' },
            { label: 'Thoát', role: 'quit' },
          ],
        },
        { label: 'Chỉnh sửa', role: 'editMenu' },
        { label: 'Hiển thị', role: 'viewMenu' },
      ]));
    }
    try { startMobileGateway(); } catch { console.warn('[mobile] Gateway chưa khởi động. Kiểm tra cấu hình HTTPS và token.'); }
    if (process.argv.includes('--smoke-ui')) {
      await runUiSmoke();
      return;
    }
    await createWindow();
    // After the window, never before it: the cameras/UI come up first.
    startUpdateChecks();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow();
    });
  }).catch((error) => {
    localServer?.stop();
    const message = redactedErrorMessage(error, 'Không khởi động được VisionAI.');
    console.error(`[startup] ${message}`);
    if (localBundle) dialog.showErrorBox('Không mở được VisionAI', message);
    app.exit(1);
  });

  app.on('window-all-closed', () => {
    stopAllStreams();
    ptzService.stopAll();
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => {
    localServer?.stop();
    stopUpdateChecks();
    stopMobileGateway();
    stopAllStreams();
    ptzService.stopAll();
  });
}
