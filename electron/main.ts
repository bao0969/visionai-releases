import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { join } from 'node:path';
import { readCameras, writeCameras, type StoredCamera } from './store';
import { startStream, stopAllStreams, stopStream } from './rtsp';

const DEV_SERVER = process.env.VISIONAI_DEV_SERVER || 'http://localhost:3000';
const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#050912',
    // The camera list holds RTSP credentials, so the renderer gets no Node
    // access at all; everything it may do goes through the preload bridge.
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Anything that is not this app opens in the real browser rather than
  // inside a window that has a preload bridge attached to it.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    stopAllStreams();
    mainWindow = null;
  });

  if (isDev) {
    void mainWindow.loadURL(DEV_SERVER);
  } else {
    // Packaging the renderer is a separate step; until it lands, a packaged
    // build still needs somewhere to load from.
    void mainWindow.loadURL(DEV_SERVER);
  }
}

function registerHandlers() {
  ipcMain.handle('cameras:list', () => readCameras());

  ipcMain.handle('cameras:save', (_event, cameras: StoredCamera[]) => {
    if (!Array.isArray(cameras)) throw new Error('Danh sách camera không hợp lệ.');
    writeCameras(cameras);
    return readCameras();
  });

  ipcMain.handle('camera:start', (event, id: string) => {
    const camera = readCameras().find((item) => item.id === id);
    if (!camera) return { ok: false, error: 'Không tìm thấy camera đã chọn.' };
    try {
      // The URL is resolved here from the stored id rather than accepted from
      // the renderer, so the page can never point FFmpeg at an address of its
      // own choosing.
      startStream(camera.id, camera.url, camera.transcode, event.sender);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Không mở được camera.' };
    }
  });

  ipcMain.handle('camera:stop', (_event, id: string) => {
    stopStream(id);
  });
}

// A second instance would fight the first for the same camera list file.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(() => {
    registerHandlers();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    stopAllStreams();
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', stopAllStreams);
}
