#!/usr/bin/env node
/**
 * Print a VISIONAI_PASSWORD_HASH for a password you type here.
 *
 * The password is read with the terminal echo turned off, is never written to
 * disk, never printed, and never passed as a command-line argument — an
 * argument would land in the shell history and in the process list, which is
 * how a password meant to be secret ends up somewhere it can be read later.
 * Only the derived hash reaches stdout, and a hash is what the server stores.
 *
 * Usage:
 *   node scripts/hash-password.mjs
 *
 * Then set the printed value as VISIONAI_PASSWORD_HASH in the Vercel project
 * settings (and in a local .env file if you run the app locally). Existing
 * sessions keep working until they expire; rotating VISIONAI_SESSION_SECRET as
 * well invalidates every session immediately, which is what you want if a
 * password has been exposed.
 *
 * The parameters below must satisfy lib/password.ts: pbkdf2-sha256, at least
 * 210,000 iterations, a salt of at least 16 bytes and a 32-byte hash.
 */

import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';

const ITERATIONS = 210_000;
const SALT_BYTES = 16;
const HASH_BYTES = 32;
const MIN_LENGTH = 12;

function readSecret(prompt) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const rl = createInterface({ input, output: process.stdout, terminal: true });
    process.stdout.write(prompt);
    // Echo off: without this the password sits in the scrollback of whatever
    // terminal it was typed into.
    const wasRaw = input.isTTY ? input.isRaw : false;
    if (input.isTTY) input.setRawMode(true);
    let value = '';
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      for (const char of text) {
        if (char === '\r' || char === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (char === '\u0003') { cleanup(); reject(new Error('Đã hủy.')); return; }
        if (char === '\u007f' || char === '\b') { value = value.slice(0, -1); continue; }
        value += char;
      }
    };
    function cleanup() {
      input.off('data', onData);
      if (input.isTTY) input.setRawMode(wasRaw);
      rl.close();
    }
    input.on('data', onData);
  });
}

const password = await readSecret('Mật khẩu mới (không hiển thị): ');
if (password.length < MIN_LENGTH) {
  console.error(`Mật khẩu phải dài ít nhất ${MIN_LENGTH} ký tự. Không có gì được tạo.`);
  process.exit(1);
}
const again = await readSecret('Nhập lại để xác nhận: ');
if (again !== password) {
  console.error('Hai lần nhập không khớp. Không có gì được tạo.');
  process.exit(1);
}

const salt = randomBytes(SALT_BYTES);
const hash = pbkdf2Sync(password, salt, ITERATIONS, HASH_BYTES, 'sha256');
const encoded = ['pbkdf2-sha256', ITERATIONS, salt.toString('base64url'), hash.toString('base64url')].join(':');

console.log('\nVISIONAI_PASSWORD_HASH=' + encoded);
console.log('\nDán giá trị trên vào Vercel → Settings → Environment Variables, rồi redeploy.');
console.log('Đổi luôn VISIONAI_SESSION_SECRET (chuỗi ngẫu nhiên ≥ 32 ký tự) nếu muốn');
console.log('mọi phiên đang đăng nhập bị vô hiệu ngay lập tức.');
