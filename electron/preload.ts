import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { CameraInput, CameraSummary } from './store';
import type { DiscoveredCamera, OnvifCameraInput } from './onvif-adapter';
import type { CameraTestResult } from './rtsp';
import type { CameraAudioProbeResult } from './audio';
import type { PtzAmount, PtzCapabilities, PtzPreset, PtzResult } from './ptz';

// `sessionId` identifies one FFmpeg run for one camera. The renderer keeps the
// id it got from `startCamera` and ignores anything stamped with a different
// one, so bytes or an exit code from a stream that has already been replaced
// cannot be appended to, or fail, the stream now playing.
type DataMessage = { id: string; sessionId: string; chunk: Uint8Array };
type ErrorMessage = { id: string; sessionId: string; message: string };

/** Narrow, typed IPC surface. Camera credentials only cross this bridge while
 * adding a camera and are never returned to the remote renderer. */
const bridge = {
  openLocalSession: (): Promise<void> => ipcRenderer.invoke('desktop:open-local-session'),
  listCameras: (): Promise<CameraSummary[]> => ipcRenderer.invoke('cameras:list'),
  addCamera: (camera: CameraInput): Promise<CameraSummary[]> => ipcRenderer.invoke('cameras:add', camera),
  deleteCamera: (id: string): Promise<CameraSummary[]> => ipcRenderer.invoke('cameras:delete', id),
  discoverOnvif: (): Promise<DiscoveredCamera[]> => ipcRenderer.invoke('onvif:discover'),
  addOnvifCamera: (camera: OnvifCameraInput): Promise<CameraSummary[]> => ipcRenderer.invoke('onvif:add', camera),
  testCamera: (id: string): Promise<CameraTestResult> => ipcRenderer.invoke('camera:test', id),
  probeCameraAudio: (id: string): Promise<CameraAudioProbeResult> => ipcRenderer.invoke('camera:probe-audio', id),
  startCamera: (id: string): Promise<{ ok: boolean; sessionId?: string; error?: string }> => ipcRenderer.invoke('camera:start', id),
  stopCamera: (id: string): Promise<void> => ipcRenderer.invoke('camera:stop', id),
  getPtzCapabilities: (id: string): Promise<PtzCapabilities> => ipcRenderer.invoke('camera:ptz-capabilities', id),
  panPtz: (input: { cameraId: string; direction: 'left' | 'right'; amount: PtzAmount }): Promise<PtzResult> => ipcRenderer.invoke('camera:ptz-pan', input),
  tiltPtz: (input: { cameraId: string; direction: 'up' | 'down'; amount: PtzAmount }): Promise<PtzResult> => ipcRenderer.invoke('camera:ptz-tilt', input),
  stopPtz: (id: string): Promise<PtzResult> => ipcRenderer.invoke('camera:ptz-stop', id),
  zoomPtz: (input: { cameraId: string; direction: 'in' | 'out'; amount: PtzAmount }): Promise<PtzResult> => ipcRenderer.invoke('camera:ptz-zoom', input),
  listPtzPresets: (id: string): Promise<PtzPreset[]> => ipcRenderer.invoke('camera:ptz-preset-list', id),
  gotoPtzPreset: (input: { cameraId: string; presetId: string }): Promise<PtzResult> => ipcRenderer.invoke('camera:ptz-preset-goto', input),
  gotoPtzHome: (id: string): Promise<PtzResult> => ipcRenderer.invoke('camera:ptz-home', id),
  onCameraData: (listener: (message: DataMessage) => void) => {
    const wrapped = (_event: IpcRendererEvent, message: DataMessage) => listener(message);
    ipcRenderer.on('camera:data', wrapped);
    return () => ipcRenderer.removeListener('camera:data', wrapped);
  },
  onCameraError: (listener: (message: ErrorMessage) => void) => {
    const wrapped = (_event: IpcRendererEvent, message: ErrorMessage) => listener(message);
    ipcRenderer.on('camera:error', wrapped);
    return () => ipcRenderer.removeListener('camera:error', wrapped);
  },
};

export type VisionAiBridge = typeof bridge;
contextBridge.exposeInMainWorld('visionai', bridge);
