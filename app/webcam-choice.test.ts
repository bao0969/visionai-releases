import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isBuiltInCamera, mayRememberWebcam, parseWebcamChoice, pickWebcam, pickWebcamChoice, serializeWebcamChoice,
} from './webcam-choice.ts';

const hp = { deviceId: 'hp-id', label: 'HP Wide Vision HD Camera (04f2:b735)' };
const ugreen = { deviceId: 'ugreen-id', label: 'UGREEN Camera 4K (eba4:6579)' };

test('camera laptop được nhận là camera tích hợp, camera USB thì không', () => {
  assert.equal(isBuiltInCamera(hp.label), true);
  assert.equal(isBuiltInCamera('Integrated Camera'), true);
  assert.equal(isBuiltInCamera('FaceTime HD Camera'), true);
  assert.equal(isBuiltInCamera(ugreen.label), false);
  assert.equal(isBuiltInCamera('Logitech BRIO'), false);
});

test('chưa chọn gì: ưu tiên camera USB ngoài thay vì camera laptop', () => {
  assert.equal(pickWebcam([hp, ugreen], '', null), 'ugreen-id');
  assert.equal(pickWebcam([ugreen, hp], '', null), 'ugreen-id');
});

test('chỉ có một camera hoặc không có camera tích hợp thì giữ thứ tự trình duyệt', () => {
  assert.equal(pickWebcam([hp], '', null), 'hp-id');
  assert.equal(pickWebcam([ugreen, { deviceId: 'logi', label: 'Logitech BRIO' }], '', null), 'ugreen-id');
});

test('lựa chọn đã nhớ thắng ưu tiên camera ngoài, khớp theo id rồi theo tên', () => {
  assert.equal(pickWebcam([hp, ugreen], '', { deviceId: 'hp-id', label: hp.label }), 'hp-id');
  // USB re-plugged: new id, same label.
  const replugged = { deviceId: 'ugreen-new-id', label: ugreen.label };
  assert.equal(pickWebcam([hp, replugged], '', { deviceId: 'ugreen-id', label: ugreen.label }), 'ugreen-new-id');
});

test('camera đang chọn còn tồn tại thì không bị đổi', () => {
  assert.equal(pickWebcam([hp, ugreen], 'hp-id', { deviceId: 'ugreen-id', label: ugreen.label }), 'hp-id');
});

test('camera đã nhớ bị rút ra thì quay về camera ngoài/khác đang có', () => {
  assert.equal(pickWebcam([hp], 'ugreen-id', { deviceId: 'ugreen-id', label: ugreen.label }), 'hp-id');
});

test('trước khi cấp quyền (id rỗng) thì để trình duyệt chọn mặc định', () => {
  assert.equal(pickWebcam([{ deviceId: '', label: '' }, { deviceId: '', label: '' }], '', null), '');
});

test('đọc/ghi lựa chọn an toàn với dữ liệu hỏng', () => {
  const raw = serializeWebcamChoice({ deviceId: 'ugreen-id', label: ugreen.label });
  assert.deepEqual(parseWebcamChoice(raw), { deviceId: 'ugreen-id', label: ugreen.label });
  assert.equal(parseWebcamChoice(null), null);
  assert.equal(parseWebcamChoice('{not json'), null);
  assert.equal(parseWebcamChoice('{"deviceId":1,"label":"x"}'), null);
  assert.equal(parseWebcamChoice('{"deviceId":"","label":""}'), null);
});

test('UGREEN đã nhớ bị rút ra: HP chỉ đứng thay tạm, không được ghi đè lựa chọn', () => {
  const remembered = { deviceId: 'ugreen-id', label: ugreen.label };
  const unplugged = pickWebcamChoice([hp], '', remembered);
  assert.deepEqual(unplugged, { deviceId: 'hp-id', reason: 'remembered-missing' });
  assert.equal(mayRememberWebcam(unplugged.reason), false);
  // Plugged back in (new id) or reloaded: the remembered UGREEN is chosen again.
  const back = pickWebcamChoice([hp, { deviceId: 'ugreen-new', label: ugreen.label }], '', remembered);
  assert.deepEqual(back, { deviceId: 'ugreen-new', reason: 'remembered' });
});

test('người dùng tự chọn HP thì được phép nhớ HP', () => {
  assert.equal(mayRememberWebcam('explicit'), true);
  assert.equal(mayRememberWebcam('remembered'), true);
  assert.equal(mayRememberWebcam('external'), true);
  assert.equal(mayRememberWebcam('none'), false);
  assert.equal(mayRememberWebcam('current'), false, 'current keeps the earlier reason; it is never a reason by itself');
});
