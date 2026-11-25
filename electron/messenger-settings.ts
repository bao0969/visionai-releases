import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { app, BrowserWindow, dialog, shell } from 'electron';
import { messengerCredentials, sendMessengerImage, sendMessengerText } from './messenger-transport';
import { updateDesktopAlertSettings } from './desktop-alert-settings';
import { formatAlertTime } from './alert-time';

const title = 'Cảnh báo Messenger';
let settingUp = false;

async function makeTestImage(date: Date) {
  const icon = readFileSync(join(process.resourcesPath, 'visionai-local', 'public', 'icon-512.png')).toString('base64');
  const page = new BrowserWindow({
    show: false, width: 512, height: 566, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    const html = `<!doctype html><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:">
      <img src="data:image/png;base64,${icon}" alt=""><div>${formatAlertTime(date)}</div>`;
    await page.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    // Both inputs come from the fixed local document above. A canvas export
    // also works when Windows cannot capture a hidden window's compositor.
    return await page.webContents.executeJavaScript(`(async () => {
      const icon = document.querySelector('img');
      await icon.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 566;
      const context = canvas.getContext('2d');
      context.fillStyle = '#10171f';
      context.fillRect(0, 0, 512, 566);
      context.drawImage(icon, 0, 0, 512, 512);
      context.fillStyle = '#fff';
      context.font = '600 24px system-ui, sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(document.querySelector('div').textContent, 256, 539);
      return canvas.toDataURL('image/png');
    })()`);
  } finally {
    if (!page.isDestroyed()) page.destroy();
  }
}

export async function configureMessenger(window: BrowserWindow, directory: string) {
  if (settingUp) return;
  settingUp = true;
  const file = join(directory, 'desktop.env');
  try {
    const credentials = messengerCredentials(parseEnv(readFileSync(file, 'utf8')));
    if (!credentials) {
      const { response } = await dialog.showMessageBox(window, {
        title, type: 'info', message: 'VisionAI cần cấu hình của Facebook Page.',
        detail: 'Thêm MESSENGER_PAGE_ID, MESSENGER_PAGE_ACCESS_TOKEN và MESSENGER_RECIPIENT_PSID vào desktop.env. Dùng Messenger cá nhân nhắn cho Page, rồi mở lại mục này để gửi thử.',
        buttons: ['Mở thư mục cấu hình', 'Đóng'], cancelId: 1, defaultId: 1,
      });
      if (response === 0) await shell.openPath(directory);
      return;
    }

    const { response } = await dialog.showMessageBox(window, {
      title, type: 'info', message: 'Kiểm tra gửi qua Messenger?',
      detail: `VisionAI sẽ gửi tin thử từ Page ${credentials.pageId} tới người nhận có PSID kết thúc bằng ${credentials.recipientId.slice(-4)}. Người nhận cần nhắn cho Page trong 24 giờ qua.`,
      buttons: ['Gửi ảnh thử', 'Gửi tin thử', 'Mở Page để nhắn', 'Hủy'], cancelId: 3, defaultId: 3,
    });
    if (response === 3) return;
    if (response === 2) {
      await shell.openExternal('https://m.me/' + credentials.pageId);
      return;
    }

    const testTime = new Date();
    const result = response === 0
      ? await sendMessengerImage(credentials, await makeTestImage(testTime))
      : await sendMessengerText(credentials, `VisionAI · Tin nhắn thử kết nối Messenger.\n${formatAlertTime(testTime)}`);
    if (window.isDestroyed()) return;
    if (!result.sent) {
      await dialog.showMessageBox(window, {
        title, type: 'warning', message: 'Chưa xác nhận được kết nối Messenger.', detail: result.detail,
      });
      return;
    }
    const { response: activate } = await dialog.showMessageBox(window, {
      title, type: 'info', message: response === 0 ? 'Meta đã nhận yêu cầu gửi ảnh thử.' : 'Meta đã nhận yêu cầu gửi tin thử.',
      detail: 'Kiểm tra tin thử trong Messenger của bạn. Chọn Dùng Messenger để chuyển kênh gửi cảnh báo và mở lại VisionAI. Tin thông thường gửi được trong 24 giờ từ lần bạn nhắn cho Page.',
      buttons: ['Dùng Messenger', 'Để sau'], cancelId: 1, defaultId: 1,
    });
    if (activate !== 0) return;

    const contents = readFileSync(file, 'utf8');
    const latest = messengerCredentials(parseEnv(contents));
    if (latest?.pageId !== credentials.pageId || latest.recipientId !== credentials.recipientId
      || latest.token !== credentials.token) {
      await dialog.showMessageBox(window, {
        title, type: 'warning', message: 'Cấu hình Messenger đã thay đổi. Hãy gửi thử lại.',
      });
      return;
    }
    updateDesktopAlertSettings(file, contents, { VISIONAI_ALERT_PROVIDER: 'messenger' });
    app.relaunch();
    app.quit();
  } catch {
    if (!window.isDestroyed()) {
      await dialog.showMessageBox(window, {
        title, type: 'error', message: 'Không thiết lập được Messenger.',
        detail: 'Kiểm tra tệp desktop.env trong thư mục cấu hình VisionAI.',
      });
    }
  } finally {
    settingUp = false;
  }
}
