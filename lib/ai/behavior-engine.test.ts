import assert from 'node:assert/strict';
import test from 'node:test';
import { scorePhoneUse, type PhoneUseSignals } from './behavior-engine.ts';

function signals(overrides: Partial<PhoneUseSignals> = {}): PhoneUseSignals {
  return {
    phoneDetection: 0.9,
    personAssociation: 0.9,
    wristProximity: 0.9,
    temporalPersistence: 0.9,
    poseConfidence: 0.9,
    headAttention: null,
    ...overrides,
  };
}

test('điện thoại trên bàn không được coi là đang sử dụng nếu không gần tay', () => {
  const result = scorePhoneUse(signals({ wristProximity: 0.05 }));
  assert.equal(result.type, 'phone_detected');
  assert.equal(result.usingPhone, false);
});

test('điện thoại gần tay và tồn tại theo thời gian tạo ứng viên using_phone', () => {
  const result = scorePhoneUse(signals());
  assert.equal(result.type, 'using_phone');
  assert.equal(result.usingPhone, true);
  assert.ok(result.confidence > 0.7);
});

test('thiếu pose hoặc association phải trả uncertain thay vì khẳng định', () => {
  const result = scorePhoneUse(signals({ personAssociation: 0.2, poseConfidence: 0.2 }));
  assert.equal(result.type, 'uncertain');
  assert.equal(result.usingPhone, false);
});

test('confidence fusion không bị một detector duy nhất chi phối', () => {
  const result = scorePhoneUse(signals({ phoneDetection: 0.99, temporalPersistence: 0.1 }));
  assert.equal(result.usingPhone, false);
  assert.ok(result.confidence < 0.7);
});
