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

  export const Discovery: {
    probe(options: { timeout: number }, callback: (error: Error | Error[] | null, cameras: OnvifCam[]) => void): void;
    on(event: 'error', listener: (error: Error) => void): void;
  };
}
