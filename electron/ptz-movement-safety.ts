type Timer = ReturnType<typeof setTimeout>;

export class PtzMovementSafety<T> {
  private readonly timers = new Map<string, Timer>();
  private readonly active = new Map<string, T>();
  private readonly timeoutMs: number;
  private readonly stopClient: (cameraId: string, client: T) => Promise<void>;

  constructor(timeoutMs: number, stopClient: (cameraId: string, client: T) => Promise<void>) {
    this.timeoutMs = timeoutMs;
    this.stopClient = stopClient;
  }

  async replace(cameraId: string, client: T) {
    const previous = this.active.get(cameraId);
    this.cancelTimer(cameraId);
    if (previous) await this.stopClient(cameraId, previous).catch(() => {});
    this.active.set(cameraId, client);
    this.timers.set(cameraId, setTimeout(() => {
      this.timers.delete(cameraId);
      this.active.delete(cameraId);
      void this.stopClient(cameraId, client).catch(() => {});
    }, this.timeoutMs));
  }

  async stop(cameraId: string, fallback: () => Promise<T>) {
    this.cancelTimer(cameraId);
    const client = this.active.get(cameraId) || await fallback();
    this.active.delete(cameraId);
    await this.stopClient(cameraId, client);
  }

  remove(cameraId: string, client: T) {
    if (this.active.get(cameraId) === client) {
      this.cancelTimer(cameraId);
      this.active.delete(cameraId);
    }
  }

  private cancelTimer(cameraId: string) {
    const timer = this.timers.get(cameraId);
    if (timer) clearTimeout(timer);
    this.timers.delete(cameraId);
  }

  stopAll() {
    for (const cameraId of this.timers.keys()) this.cancelTimer(cameraId);
    for (const [cameraId, client] of this.active) void this.stopClient(cameraId, client).catch(() => {});
    this.active.clear();
  }
}
