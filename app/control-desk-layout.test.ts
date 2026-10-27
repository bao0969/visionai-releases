import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const page = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('./globals.css', import.meta.url), 'utf8');
const controls = readFileSync(new URL('./camera-controls.tsx', import.meta.url), 'utf8');
const history = readFileSync(new URL('./alert-history-panel.tsx', import.meta.url), 'utf8');

const rule = (selector: string) => css.match(new RegExp(`\\${selector} \\{([^}]*)\\}`))?.[1] ?? '';

test('recent alerts sit in the column beside the video, mounted once', () => {
  assert.equal(page.match(/<AlertHistoryPanel\b/g)?.length, 1);
  const side = page.indexOf('<aside className="side-column"');
  const sideEnd = page.indexOf('</aside>', side);
  const panel = page.indexOf('<AlertHistoryPanel');
  assert.ok(side > 0 && panel > side && panel < sideEnd, 'AlertHistoryPanel must render inside the side column');
  // Status first, then alerts: the operator reads the state before the list.
  assert.ok(page.indexOf('<SystemStatePanel') > side && page.indexOf('<SystemStatePanel') < panel);
});

test('settings and diagnostics start folded, below the camera and alerts', () => {
  const grid = page.indexOf('<div className="details-grid">');
  assert.ok(grid > page.indexOf('</aside>'));
  const folds = page.slice(grid).match(/<details className="fold"[^>]*>/g) ?? [];
  assert.equal(folds.length, 2);
  for (const fold of folds) assert.doesNotMatch(fold, /\bopen\b/);
  // Still mounted, only collapsed: the zone and capability panels keep their state.
  assert.ok(page.indexOf('<IntrusionZonePanel') > grid);
  assert.ok(page.indexOf('<CapabilityRulesPanel') > grid);
});

test('the camera starts and stops from the control row', () => {
  assert.match(controls, /onClick=\{onStartCamera\}/);
  assert.match(controls, /disabled=\{loading\}/);
  assert.match(controls, /onClick=\{onStopCamera\}>Dừng camera</);
  assert.match(page, /onStartCamera=\{startCamera\}/);
});

test('no source-independent privacy claim and no promotional banner', () => {
  assert.doesNotMatch(page, /Xử lý riêng tư|VISION AI TRÊN THIẾT BỊ|hero-strip/);
  // Imou video crosses the vendor cloud, and the copy for that source says so.
  assert.match(page, /videoSource === 'imou'\s*\?\s*\{ short: 'Imou Cloud', processing: 'Video đi qua máy chủ Imou/);
});

test('the stage letterboxes the feed instead of letting it overflow', () => {
  assert.match(rule('.camera-stage'), /grid-template: minmax\(0, 100%\) \/ minmax\(0, 100%\)/);
  for (const selector of ['.source-video', '.camera-canvas']) {
    assert.match(rule(selector), /object-fit: contain/);
    assert.match(rule(selector), /min-height: 0/);
  }
  // Chromium pauses a video that is not rendered; see the note in globals.css.
  assert.doesNotMatch(rule('.source-video'), /display: none/);
});

test('the palette is the agreed one: no gradients, glows or glass', () => {
  for (const token of ['--bg: #111719', '--surface: #1a2225', '--elevated: #202b2e', '--border: #344044',
    '--text: #edf1ee', '--muted: #9aa9a8', '--accent: #8fc8bd', '--warning: #dab16e', '--danger: #da756f']) {
    assert.ok(css.includes(token), `missing token ${token}`);
  }
  assert.doesNotMatch(css, /gradient\(|backdrop-filter|box-shadow: 0 \d+px \d{2,}px/);
});

test('an alert card with evidence opens from the keyboard as well as by click', () => {
  assert.match(history, /onKeyDown=\{item\.image \? openOnKey\(item\) : undefined\}/);
  assert.match(history, /event\.key !== 'Enter' && event\.key !== ' '/);
  assert.match(history, /clickEvent\.stopPropagation\(\); onSaveClip\(item\);/);
});
