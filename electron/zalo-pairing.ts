import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { app, dialog, shell, type BrowserWindow } from 'electron';
import { updateDesktopAlertSettings } from './desktop-alert-settings';

let pairing = false;

function readToken(contents: string) {
  return (parseEnv(contents).ZALO_BOT_TOKEN ?? process.env.ZALO_BOT_TOKEN ?? '').trim();
}

async function findPairingChat(token: string, code: string) {
  const deadline = Date.now() + 27_000;
  while (Date.now() < deadline) {
    const response = await fetch(`https://bot-api.zaloplatforms.com/bot${encodeURIComponent(token)}/getUpdates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeout: 4 }),
      redirect: 'error',
      signal: AbortSignal.timeout(7_000),
    });
    const update = await response.json() as {
      ok?: boolean;
      result?: { event_name?: string; message?: { text?: string; chat?: { id?: string; chat_type?: string } } };
    };
    if (!response.ok || update?.ok !== true) {
      throw new Error('Zalo từ chối đọc tin nhắn. Kiểm tra token và dùng bot chưa cấu hình webhook.');
    }
    const event = update.result;
    const chat = event?.message?.chat;
    if (event?.event_name === 'message.text.received' && event.message?.text?.trim() === code
      && chat?.chat_type === 'PRIVATE' && typeof chat.id === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(chat.id)) {
      return chat.id;
    }
    await delay(200);
  }
  return null;
}

function savePairing(file: string, token: string, chatId: string) {
  const contents = readFileSync(file, 'utf8');
  if (readToken(contents) !== token) return false;
  updateDesktopAlertSettings(file, contents, { VISIONAI_ALERT_PROVIDER: 'zalo', ZALO_CHAT_ID: chatId });
  return true;
}

export async function pairZalo(window: BrowserWindow, directory: string) {
  if (pairing) return;
  pairing = true;
  const file = join(directory, 'desktop.env');
  const title = 'Cảnh báo Zalo';
  try {
    const token = readToken(readFileSync(file, 'utf8'));
    if (!/^[a-zA-Z0-9._~:+-]{8,512}$/.test(token)) {
      const { response } = await dialog.showMessageBox(window, {
        title, type: 'info', message: 'VisionAI cần token của Zalo Bot.',
        detail: 'Tạo bot trong Zalo Bot Manager. Thêm dòng ZALO_BOT_TOKEN= theo sau bởi token vào desktop.env, lưu tệp rồi chọn Ghép bot Zalo lại.',
        buttons: ['Mở thư mục cấu hình', 'Đóng'], cancelId: 1,
      });
      if (response === 0) await shell.openPath(directory);
      return;
    }

    const code = `visionai-${randomBytes(5).toString('hex')}`;
    const { response } = await dialog.showMessageBox(window, {
      title, type: 'info', message: 'Nhắn mã này cho bot bằng Zalo cá nhân của bạn.',
      detail: `${code}\n\nSau khi gửi mã trong cuộc trò chuyện riêng với bot, chọn Tìm cuộc trò chuyện.`,
      buttons: ['Tìm cuộc trò chuyện', 'Hủy'], cancelId: 1, defaultId: 1,
    });
    if (response !== 0) return;
    const chatId = await findPairingChat(token, code);
    if (!chatId || !savePairing(file, token, chatId)) {
      await dialog.showMessageBox(window, {
        title, type: 'warning', message: chatId
          ? 'Token đã thay đổi trong khi ghép. Hãy ghép lại.'
          : 'Chưa thấy tin nhắn có mã ghép. Kiểm tra đã gửi vào cuộc trò chuyện riêng với bot rồi thử lại.',
      });
      return;
    }
    const restart = await dialog.showMessageBox(window, {
      title, type: 'info', message: 'Đã ghép Zalo làm kênh nhận cảnh báo.',
      detail: 'Mở lại VisionAI để áp dụng. Nếu camera đang chạy, bạn có thể mở lại ứng dụng sau.',
      buttons: ['Mở lại VisionAI', 'Để sau'], cancelId: 1, defaultId: 1,
    });
    if (restart.response === 0) {
      app.relaunch();
      app.quit();
    }
  } catch {
    if (!window.isDestroyed()) {
      await dialog.showMessageBox(window, {
        title, type: 'error', message: 'Chưa ghép được với Zalo.',
        detail: 'Kiểm tra mạng, token trong desktop.env và dùng bot riêng chưa cấu hình webhook.',
      });
    }
  } finally {
    pairing = false;
  }
}
