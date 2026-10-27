import { createHash } from 'node:crypto';
import { Discovery, type OnvifCam } from 'onvif';
import { redactedErrorMessage } from './stream-sessions';
import { ONVIF_STREAM_INVALID, validateOnvifStreamUri } from './camera-url';

export type DiscoveredCamera = {
  id: string;
  name: string;
  address: string;
};

export type OnvifCameraInput = {
  discoveryId: string;
  name?: string;
  username?: string;
  password?: string;
  transcode?: boolean;
};

const discovered = new Map<string, OnvifCam>();

// ONVIF discovery is multicast: one malformed reply must not become an
// unhandled EventEmitter `error` and terminate the desktop process.
Discovery.on('error', () => {});

function idFor(camera: OnvifCam) {
  return createHash('sha256')
    .update(`${camera.urn || ''}|${camera.hostname}|${camera.port}|${camera.path}`)
    .digest('hex')
    .slice(0, 20);
}

export function discoverOnvif(timeout = 5_000): Promise<DiscoveredCamera[]> {
  return new Promise((resolve, reject) => {
    Discovery.probe({ timeout }, (error, cameras = []) => {
      // Some devices send one malformed reply alongside valid replies. Keep
      // the usable cameras and only fail when discovery found nothing at all.
      if (error && cameras.length === 0) {
        const first = Array.isArray(error) ? error[0] : error;
        // Discovery runs before any credential is supplied, but the library's
        // error is still third-party text on its way to the renderer.
        reject(new Error(redactedErrorMessage(first, 'Không quét được camera ONVIF.')));
        return;
      }
      discovered.clear();
      const result = cameras.map((camera) => {
        const id = idFor(camera);
        discovered.set(id, camera);
        return {
          id,
          name: `Camera ${camera.hostname}`,
          address: `${camera.hostname}:${camera.port || 80}`,
        };
      });
      resolve(result);
    });
  });
}

export function resolveOnvifStream(input: OnvifCameraInput): Promise<{
  name: string;
  url: string;
  transcode: boolean;
  onvifHost: string;
  onvifPort: number;
  onvifUsername: string;
  onvifPassword: string;
}> {
  const camera = discovered.get(input.discoveryId);
  if (!camera) {
    return Promise.reject(new Error('Kết quả quét đã hết hạn. Hãy quét lại camera trong mạng.'));
  }
  camera.username = input.username?.trim() || '';
  camera.password = input.password || '';
  camera.timeout = 12_000;

  return new Promise((resolve, reject) => {
    camera.connect((connectError) => {
      if (connectError) {
        // The library quotes the device URL it failed against, and by this point
        // that URL has been given the username and password. This rejection is
        // serialized straight to the renderer by ipcMain.handle.
        reject(new Error(`Không đăng nhập được camera ONVIF: ${redactedErrorMessage(
          connectError,
          'camera từ chối thông tin đăng nhập.',
          [camera.username, camera.password],
        )}`));
        return;
      }
      camera.getStreamUri({ protocol: 'RTSP' }, (streamError, result) => {
        if (streamError || !result?.uri) {
          reject(new Error(`Camera không trả địa chỉ RTSP: ${redactedErrorMessage(
            streamError,
            'không có luồng',
            [camera.username, camera.password],
          )}`));
          return;
        }
        let uri: URL;
        try {
          // The device chose this address. Only an RTSP stream on the device
          // that was discovered may receive the credentials typed for it.
          uri = validateOnvifStreamUri(result.uri, camera.hostname);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(ONVIF_STREAM_INVALID));
          return;
        }
        try {
          if (camera.username) uri.username = camera.username;
          if (camera.password) uri.password = camera.password;
          resolve({
            name: input.name?.trim() || `Camera ${camera.hostname}`,
            url: uri.toString(),
            transcode: Boolean(input.transcode),
            onvifHost: camera.hostname,
            onvifPort: Number(camera.port) || 80,
            onvifUsername: camera.username || '',
            onvifPassword: camera.password || '',
          });
        } catch {
          reject(new Error('Camera ONVIF trả về địa chỉ RTSP không hợp lệ.'));
        }
      });
    });
  });
}
