import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BEHAVIOR_CAPABILITIES,
  activeWeaponClassIds,
  unavailableBehaviorSummary,
} from './behavior-capabilities.ts';

test('punching không được production-enable khi temporal_lr_v2 chưa deploy được', () => {
  assert.equal(BEHAVIOR_CAPABILITIES.punching.available, false);
  assert.match(BEHAVIOR_CAPABILITIES.punching.reason, /MediaPipe|CCTV|production/i);
});

test('fighting holding_weapon và slapping đều fail closed explicit', () => {
  for (const behavior of ['fighting', 'holding_weapon', 'slapping'] as const) {
    assert.equal(BEHAVIOR_CAPABILITIES[behavior].available, false);
    assert.equal(BEHAVIOR_CAPABILITIES[behavior].model, null);
  }
});

test('không còn classId weapon-model nào được phép tạo production event', () => {
  assert.deepEqual(activeWeaponClassIds(), []);
});

test('UI summary nêu rõ hành vi không khả dụng thay vì confidence giả', () => {
  const summary = unavailableBehaviorSummary();
  assert.match(summary, /không khả dụng/i);
  assert.match(summary, /đấm/i);
  assert.match(summary, /bạo lực/i);
  assert.match(summary, /vũ khí/i);
  assert.match(summary, /tát/i);
});

test('knife vẫn khả dụng và độc lập với weapon model', () => {
  assert.equal(BEHAVIOR_CAPABILITIES.knife.available, true);
  assert.equal(BEHAVIOR_CAPABILITIES.knife.model, 'knife');
});
