import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { CameraInput, CameraSummary } from './store';
import type { DiscoveredCamera, OnvifCameraInput } from './onvif-adapter';
import type { CameraTestResult } from './rtsp';

type DataMessage = { id: string; chunk: Uint8Array };
type ErrorMessage = { id: string; message: string };

/** Narrow, typed IPC surface. Camera credentials only cross this bridge while
 * adding a camera and are never returned to the remote renderer. */
const bridge = {
  listCameras: (): Promise<CameraSummary[]> => ipcRenderer.invoke('cameras:list'),
  addCamera: (camera: CameraInput): Promise<CameraSummary[]> => ipcRenderer.invoke('cameras:add', camera),
  deleteCamera: (id: string): Promise<CameraSummary[]> => ipcRenderer.invoke('cameras:delete', id),
  discoverOnvif: (): Promise<DiscoveredCamera[]> => ipcRenderer.invoke('onvif:discover'),
  addOnvifCamera: (camera: OnvifCameraInput): Promise<CameraSummary[]> => ipcRenderer.invoke('onvif:add', camera),
  testCamera: (id: string): Promise<CameraTestResult> => ipcRenderer.invoke('camera:test', id),
  startCamera: (id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('camera:start', id),
  stopCamera: (id: string): Promise<void> => ipcRenderer.invoke('camera:stop', id),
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
