export type CameraIdentity = Readonly<{ cameraId: string; cameraName: string }>;

/** Use the stream the browser actually opened, including a temporary stand-in
 * when the remembered camera is absent. Picker state can still be a render old. */
export function openedWebcamIdentity(track: Pick<MediaStreamTrack, 'getSettings' | 'label'> | undefined): CameraIdentity {
  return { cameraId: track?.getSettings().deviceId || 'default', cameraName: track?.label || 'Camera mặc định' };
}
