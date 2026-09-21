const { spawn } = require('node:child_process');
const { rmSync, mkdtempSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const electron = require('electron');
const userData = mkdtempSync(join(tmpdir(), 'visionai-smoke-'));
const html = '<!doctype html><html data-visionai-smoke="ready"><meta charset="utf-8"><title>VisionAI smoke</title><body>VisionAI Electron smoke fixture</body></html>';

const server = createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== '/') {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }
  response.writeHead(200, {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'",
    'Content-Type': 'text/html; charset=utf-8',
  });
  response.end(html);
});

let child = null;
let timedOut = false;

function cleanup() {
  server.close();
  rmSync(userData, { recursive: true, force: true });
}

server.on('error', (error) => {
  console.error(`Electron smoke fixture failed: ${error.message}`);
  cleanup();
  process.exitCode = 1;
});

server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Smoke fixture did not bind a TCP port.');
  const appUrl = `http://127.0.0.1:${address.port}`;
  child = spawn(electron, ['.', '--smoke-ui'], {
    cwd: __dirname,
    env: {
      ...process.env,
      VISIONAI_DEV_SERVER: appUrl,
      VISIONAI_SMOKE_USER_DATA: userData,
    },
    shell: false,
    stdio: 'inherit',
    windowsHide: true,
  });

  const timeout = setTimeout(() => {
    timedOut = true;
    console.error('Electron smoke timed out after 30 seconds.');
    child.kill();
  }, 30_000);

  child.on('error', (error) => {
    clearTimeout(timeout);
    console.error(`Electron smoke failed to start: ${error.message}`);
    cleanup();
    process.exitCode = 1;
  });
  child.on('exit', (code, signal) => {
    clearTimeout(timeout);
    cleanup();
    if (timedOut || signal || code !== 0) process.exitCode = 1;
  });
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child?.kill();
    cleanup();
    process.exit(1);
  });
}
