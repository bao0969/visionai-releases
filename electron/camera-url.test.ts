import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CAMERA_URL_SCHEME,
  cameraSecrets,
  FFMPEG_INPUT_PROTOCOL_ARGS,
  FFMPEG_INPUT_PROTOCOLS,
  ONVIF_STREAM_INVALID,
  ONVIF_STREAM_OTHER_HOST,
  validateCameraUrl,
  validateOnvifStreamUri,
} from './camera-url.ts';
import { redactCredentials } from './stream-sessions.ts';

// Credentialed addresses are assembled at runtime so the repository never holds
// a credential-shaped literal that the leak guard would have to reject.
const user = 'operator-name';
const password = 'p@ss-MatKhau-9';
const withLogin = (scheme: string, host: string, path = '/stream1') =>
  [scheme, '://', user, ':', encodeURIComponent(password), '@', host, path].join('');

test('RTSP and RTSPS camera addresses are accepted and normalized', () => {
  assert.equal(validateCameraUrl('  rtsp://192.0.2.10:554/live  '), 'rtsp://192.0.2.10:554/live');
  assert.equal(validateCameraUrl('rtsps://cam.example/stream'), 'rtsps://cam.example/stream');
  assert.ok(validateCameraUrl(withLogin('rtsp', '192.0.2.10:554')).startsWith('rtsp://'));
});

test('anything FFmpeg could open that is not RTSP is refused before it reaches FFmpeg', () => {
  const refused = [
    withLogin('http', '192.0.2.10'),
    'https://192.0.2.10/cgi-bin/reboot',
    'file:///C:/Windows/win.ini',
    'file:C:/Users/someone/video.mp4',
    'concat:a.mp4|b.mp4',
    'subfile,,start,0,end,10,,:rtsp://192.0.2.10/live',
    'data:text/plain;base64,AAAA',
    'C:\\Users\\someone\\video.mp4',
    '-i',
    '',
  ];
  for (const raw of refused) {
    assert.throws(() => validateCameraUrl(raw), (error: Error) => {
      // The message is fixed text and never echoes the address.
      assert.equal(error.message.includes(user), false);
      assert.equal(error.message.includes('192.0.2.10'), false);
      return true;
    }, raw);
  }
  assert.throws(() => validateCameraUrl(withLogin('http', '192.0.2.10')), new RegExp(CAMERA_URL_SCHEME.slice(0, 20)));
  assert.throws(() => validateCameraUrl(undefined));
  assert.throws(() => validateCameraUrl({ url: 'rtsp://192.0.2.10/' }));
});

test('FFmpeg input is limited to the protocols RTSP over TCP or TLS needs', () => {
  const allowed = FFMPEG_INPUT_PROTOCOLS.split(',');
  for (const needed of ['rtsp', 'tcp', 'tls']) assert.ok(allowed.includes(needed), needed);
  for (const forbidden of ['file', 'http', 'https', 'concat', 'subfile', 'data', 'pipe', 'hls', 'crypto', 'ftp', 'smb']) {
    assert.equal(allowed.includes(forbidden), false, forbidden);
  }
  assert.deepEqual([...FFMPEG_INPUT_PROTOCOL_ARGS], ['-protocol_whitelist', FFMPEG_INPUT_PROTOCOLS]);
});

test('an ONVIF stream address must be RTSP on the device that was discovered', () => {
  assert.equal(validateOnvifStreamUri('rtsp://192.0.2.10:554/onvif1', '192.0.2.10').hostname, '192.0.2.10');
  // rtsp: is not a WHATWG special scheme, so the host keeps its case; the
  // comparison must not.
  assert.equal(validateOnvifStreamUri('rtsp://CAM.local/onvif1', 'cam.local').hostname.toLowerCase(), 'cam.local');
  assert.equal(validateOnvifStreamUri('rtsp://[fe80::1]:554/live', '[fe80::1]').port, '554');
  assert.equal(validateOnvifStreamUri('rtsp://[fe80::1]:554/live', 'fe80::1').port, '554');

  assert.throws(() => validateOnvifStreamUri('rtsp://198.51.100.7/live', '192.0.2.10'), { message: ONVIF_STREAM_OTHER_HOST });
  assert.throws(() => validateOnvifStreamUri('http://192.0.2.10/live', '192.0.2.10'), { message: ONVIF_STREAM_INVALID });
  assert.throws(() => validateOnvifStreamUri('file:///C:/x', '192.0.2.10'), { message: ONVIF_STREAM_INVALID });
  assert.throws(() => validateOnvifStreamUri('not a url', '192.0.2.10'), { message: ONVIF_STREAM_INVALID });
  assert.throws(() => validateOnvifStreamUri(undefined, '192.0.2.10'), { message: ONVIF_STREAM_INVALID });
  assert.throws(() => validateOnvifStreamUri('rtsp://192.0.2.10/live', ''), { message: ONVIF_STREAM_OTHER_HOST });
});

test('device or library text is stripped of every form of the camera credentials', () => {
  const ptzUser = 'ptz-operator';
  const ptzSecret = ['MatKhau', 'Onvif', '42'].join('-');
  const camera = { url: withLogin('rtsp', '192.0.2.10:554'), onvifUsername: ptzUser, onvifPassword: ptzSecret };
  const secrets = cameraSecrets(camera);
  const message = [
    `SOAP Fault: user ${ptzUser} with ${ptzSecret} rejected`,
    `decoded ${password} and encoded ${encodeURIComponent(password)}`,
    `while opening ${camera.url}`,
  ].join('; ');
  const redacted = redactCredentials(message, secrets);
  for (const leaked of [ptzUser, ptzSecret, password, encodeURIComponent(password), user]) {
    assert.equal(redacted.includes(leaked), false, leaked);
  }
  assert.match(redacted, /SOAP Fault/);
  assert.deepEqual(cameraSecrets(undefined), []);
  assert.deepEqual(cameraSecrets({ url: 'not a url' }), ['not a url']);
});
