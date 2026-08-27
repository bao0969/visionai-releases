declare module 'onvif' {
  export type OnvifCam = {
    hostname: string;
    port: number | string;
    path: string;
    urn?: string;
    username?: string;
    password?: string;
    timeout?: number;
    connect(callback: (error?: Error | null) => void): void;
    getStreamUri(options: { protocol: 'RTSP' }, callback: (error: Error | null, result?: { uri?: string }) => void): void;
  };

  export class Cam {
    constructor(options: { hostname: string; port?: number; username?: string; password?: string; timeout?: number; autoconnect?: boolean });
    activeSource?: { profileToken?: string; ptz?: { token?: string } };
    presets?: Record<string, { $?: { token?: string }; name?: string }>;
    connect(callback: (error?: Error | null) => void): void;
    getConfigurationOptions(token: string, callback: (error: Error | null, result?: unknown) => void): void;
    getPresets(callback: (error: Error | null, result?: Record<string, { $?: { token?: string }; name?: string }>) => void): void;
    relativeMove(options: Record<string, unknown>, callback: (error: Error | null) => void): void;
    continuousMove(options: Record<string, unknown>, callback: (error: Error | null) => void): void;
    stop(options: Record<string, unknown>, callback: (error: Error | null) => void): void;
    gotoPreset(options: Record<string, unknown>, callback: (error: Error | null) => void): void;
    gotoHomePosition(options: Record<string, unknown>, callback: (error: Error | null) => void): void;
  }

  export const Discovery: {
    probe(options: { timeout: number }, callback: (error: Error | Error[] | null, cameras: OnvifCam[]) => void): void;
    on(event: 'error', listener: (error: Error) => void): void;
  };
}
