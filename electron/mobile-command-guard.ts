/** One physical action at most for each finalized utterance, including while ONVIF is still pending. */
export class MobileCommandConflict extends Error {}

export class MobileCommandGuard<T> {
  private readonly commands = new Map<string, { cameraId: string; result: Promise<T>; at: number }>();

  run(id: string, cameraId: string, execute: () => Promise<T>): Promise<T> {
    const existing = this.commands.get(id);
    if (existing) {
      if (existing.cameraId !== cameraId) throw new MobileCommandConflict('Mã lượt nói đã dùng cho camera khác.');
      return existing.result;
    }
    const result = Promise.resolve().then(execute);
    this.commands.set(id, { cameraId, result, at: Date.now() });
    return result;
  }

  prune(now = Date.now()) {
    for (const [id, command] of this.commands) if (now - command.at > 5 * 60_000) this.commands.delete(id);
  }
}
