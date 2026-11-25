import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { config } from '../../proxy.ts';

const require = createRequire(import.meta.url);
const { tryToParsePath } = require('next/dist/lib/try-to-parse-path.js') as {
  tryToParsePath(route: string): { regexStr?: string; error?: unknown };
};

/**
 * The same expansion Next applies to a proxy matcher
 * (next/dist/build/analysis/get-page-static-info.js, getMiddlewareMatchers):
 * an optional `_next/data` prefix, the source, then the data/RSC transport
 * suffixes. Matched at runtime with `new RegExp(regexp)` and no flags
 * (shared/lib/router/utils/middleware-route-matcher.js).
 */
function compile(source: string) {
  const expanded = `/:nextData(_next/data/[^/]{1,})?${source}{(\\.json|\\.rsc|\\.segments/.+\\.segment\\.rsc)}?`;
  const parsed = tryToParsePath(expanded);
  assert.ok(!parsed.error && parsed.regexStr, `matcher không biên dịch được: ${source}`);
  return new RegExp(parsed.regexStr);
}

const matchers = config.matcher.map(compile);
const proxied = (path: string) => matchers.some((matcher) => matcher.test(path));

test('trang đăng nhập, API công khai và biểu tượng vẫn không qua proxy', () => {
  for (const path of [
    '/login', '/login.rsc', '/login.segments/_tree.segment.rsc',
    '/api/auth/login', '/api/auth/session', '/api/health', '/api/wifi-sensing/ingest', '/api/messenger/webhook',
    '/favicon.svg', '/apple-touch-icon.png', '/icon-512.png', '/manifest.webmanifest', '/og.png',
    '/_next/static/chunks/main.js', '/_next/image',
  ]) {
    assert.equal(proxied(path), false, `${path} phải công khai`);
  }
});

test('đường dẫn chỉ trùng tiền tố với ngoại lệ vẫn phải đăng nhập', () => {
  for (const path of [
    '/', '/loginX', '/login-history', '/login/admin',
    '/api/healthz', '/api/health/details',
    '/api/auth/login-history', '/api/auth/sessions', '/api/auth/session/all', '/api/auth/logout',
    '/api/wifi-sensing/ingestx', '/api/wifi-sensing/ingest/replay', '/api/wifi-sensing/stream',
    '/api/messenger', '/api/messenger/webhookx', '/api/messenger/webhook/replay',
    '/og.png.bak', '/favicon.svgz', '/icon-512.png/x', '/manifest.webmanifest.json',
    '/models/manifest.json', '/models/yolo26s.onnx', '/api/imou/media', '/api/alerts',
  ]) {
    assert.equal(proxied(path), true, `${path} phải qua proxy`);
  }
});
