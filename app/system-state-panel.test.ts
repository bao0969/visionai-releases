import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const panelSource = readFileSync(new URL('./system-state-panel.tsx', import.meta.url), 'utf8');
const pageSource = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');

test('system state panel keeps every operator status readout', () => {
  for (const label of [
    'Tư thế', 'Điện thoại', 'Nguy hiểm', 'Dao (chưa kiểm chứng camera thật)',
    'Vùng cấm', 'Chất lượng ảnh', 'Khung hình', 'Model', 'Hiệu năng',
    'Đồng bộ cảnh báo', 'Wi‑Fi CSI',
  ]) {
    assert.ok(panelSource.includes(label), `missing status label: ${label}`);
  }
});

test('evidence collection remains an explicit operator opt-in', () => {
  assert.match(panelSource, /type="checkbox"/);
  assert.match(panelSource, /checked=\{collectFullFrames\}/);
  assert.match(panelSource, /onEvidenceCollectionChange\(event\.target\.checked\)/);
  assert.match(panelSource, /evidenceFullFrameLimit/);
});

test('dashboard passes live state into the extracted panel', () => {
  assert.match(pageSource, /<SystemStatePanel/);
  for (const prop of [
    'level', 'headline', 'detail', 'postureState', 'phoneState', 'dangerState',
    'knifeState', 'intrusionState', 'cameraQualityState', 'frameState',
    'modelRegistryState', 'perfState', 'deliveryState', 'wifiStateLabel',
    'collectFullFrames', 'loadingText',
  ]) {
    assert.match(pageSource, new RegExp(`${prop}=\\{${prop}\\}`), `missing prop: ${prop}`);
  }
  assert.match(pageSource, /onEvidenceCollectionChange=\{persistEvidenceCollection\}/);
});
