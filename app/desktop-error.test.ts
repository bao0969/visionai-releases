import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopErrorMessage } from './desktop-error.ts';

const ipc = (channel: string, message: string) => new Error(`Error invoking remote method '${channel}': Error: ${message}`);

test('a Vietnamese reason from the desktop app is shown without the Electron IPC wrapper', () => {
  assert.equal(
    desktopErrorMessage(ipc('cameras:add', 'Không kết nối được camera: Sai tên đăng nhập hoặc mật khẩu camera.'), 'Không thêm được camera.'),
    'Không kết nối được camera: Sai tên đăng nhập hoặc mật khẩu camera.',
  );
});

test('an ONVIF login refusal in library English becomes a reason the operator can act on', () => {
  assert.equal(
    desktopErrorMessage(ipc('onvif:add', 'Không đăng nhập được camera ONVIF: ter:NotAuthorized Sender not Authorized'), 'Không thêm được camera ONVIF.'),
    'Không đăng nhập được camera ONVIF: Camera từ chối tài khoản hoặc mật khẩu.',
  );
});

test('library text with a device URL keeps the main-process sentence and drops the URL', () => {
  const result = desktopErrorMessage(
    ipc('onvif:add', 'Camera không trả địa chỉ RTSP: Wrong ONVIF SOAP response from http://172.16.19.173:80/onvif/media_service'),
    'Không thêm được camera ONVIF.',
  );
  assert.equal(result, 'Camera không trả địa chỉ RTSP.');
  assert.doesNotMatch(result, /172\.16|onvif\//);
});

test('a network failure says the camera cannot be reached', () => {
  assert.equal(
    desktopErrorMessage(ipc('onvif:add', 'Không đăng nhập được camera ONVIF: connect ETIMEDOUT 172.16.19.173:80'), 'x'),
    'Không đăng nhập được camera ONVIF: Không liên lạc được với camera qua mạng.',
  );
});

test('anything else still falls back to the caller sentence', () => {
  assert.equal(desktopErrorMessage(ipc('onvif:add', 'Unexpected token < in JSON at position 0'), 'Không thêm được camera ONVIF.'), 'Không thêm được camera ONVIF.');
  assert.equal(desktopErrorMessage('boom', 'Không thêm được camera ONVIF.'), 'Không thêm được camera ONVIF.');
});
