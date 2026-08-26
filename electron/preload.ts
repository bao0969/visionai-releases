import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { StoredCamera } from './store';

type DataMessage = { id: string; chunk: Uint8Array };
type ErrorMessage = { id: string; message: string };

/** The only surface the renderer can reach. Nothing here takes a path, a
 * command, or anything else the page could turn into arbitrary execution -
 * the renderer names a camera and receives bytes, and that is all. */
const bridge = {
  listCameras: (): Promise<StoredCamera[]> => ipcRenderer.invoke('cameras:list'),
  saveCameras: (cameras: StoredCamera[]): Promise<StoredCamera[]> =>
    ipcRenderer.invoke('cameras:save', cameras),

  startCamera: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('camera:start', id),
  stopCamera: (id: string): Promise<void> => ipcRenderer.invoke('camera:stop', id),

  /** Both return an unsubscribe function. Handing the caller the exact
   * listener back is what makes cleanup possible; removeAllListeners here
   * would let one component tear down another component's subscription. */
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

// Presence of this object is how the renderer tells the two builds apart: the
// desktop app offers RTSP sources, the browser build simply does not see it.
contextBridge.exposeInMainWorld('visionai', bridge);
