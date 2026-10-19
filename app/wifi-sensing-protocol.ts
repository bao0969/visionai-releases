export const WIFI_PROTOCOL_VERSION = 1;
export const MAX_SERIAL_LINE_BYTES = 2048;

/**
 * Firmware 0.6.2+: a random id drawn once per boot and sent on every line. A new
 * id is a reboot; the same id with a `seq` already seen is a replay. Older
 * firmware leaves it out, and reboots are then told from the counters alone.
 */
type BootId = { boot?: number };
export type HelloPacket = BootId & {
  type: 'hello'; protocolVersion: 1; seq: number; timeMs: number;
  chip: 'ESP32-C6'; firmwareVersion: string; bins: number;
};
export type StatusPacket = BootId & {
  type: 'status'; protocolVersion: 1; seq: number; timeMs: number;
  wifi: 'connected' | 'connecting' | 'disconnected' | 'unconfigured';
  rssi: number; channel: number; csiEnabled: boolean; firmwareVersion: string; csiPackets: number; dropped: number;
  /** CSI frames per second from the associated AP over the last status period (Arduino firmware). */
  pps?: number;
};
export type CsiPacket = BootId & {
  type: 'csi_features'; protocolVersion: 1; seq: number; timeMs: number;
  csiPackets: number; windowPackets: number; dropped: number;
  rssi: number; channel: number; csiLen: number; amplitude: number[];
  /** Optional window features from the Arduino firmware: frames/s, mean and temporal variance of per-frame power. */
  pps?: number; amplitudeMean?: number; amplitudeVariance?: number;
  /** Firmware 0.3+: mean of 1 - Pearson r between AP frames' subcarrier power ~150 ms apart. Gain-independent. */
  jitter?: number;
  /** Firmware 0.5+: the same ~300 ms apart; slower body motion such as walking shows here. */
  jitterSlow?: number;
};
export type WifiProtocolPacket = HelloPacket | StatusPacket | CsiPacket;
export type PacketParseResult = { kind: 'packet'; packet: WifiProtocolPacket }
  | { kind: 'log' } | { kind: 'ignored'; type: string } | { kind: 'error'; reason: string };

const KNOWN_TYPES = new Set(['hello', 'status', 'csi_features']);
const integer = (value: unknown, minimum = 0) => Number.isSafeInteger(value) && (value as number) >= minimum;
const rssi = (value: unknown) => Number.isInteger(value) && (value as number) >= -120 && (value as number) <= 0;
/** Optional numeric fields: absent is fine, present must be a finite non-negative number. */
const optionalMetric = (value: unknown) => value === undefined
  || (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9);

export function parseWifiProtocolLine(line: string): PacketParseResult {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith('{')) return { kind: 'log' };
  if (new TextEncoder().encode(trimmed).byteLength > MAX_SERIAL_LINE_BYTES) return { kind: 'error', reason: 'line too long' };
  let value: unknown;
  try { value = JSON.parse(trimmed); } catch { return { kind: 'error', reason: 'invalid JSON' }; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { kind: 'error', reason: 'invalid packet' };
  const p = value as Record<string, unknown>;
  // A newer firmware may add message types; they are skipped, not counted as corruption.
  if (typeof p.type === 'string' && !KNOWN_TYPES.has(p.type)) return { kind: 'ignored', type: p.type.slice(0, 32) };
  if (p.protocolVersion !== WIFI_PROTOCOL_VERSION) return { kind: 'error', reason: 'unsupported protocol version' };
  if (!integer(p.seq) || !integer(p.timeMs)) return { kind: 'error', reason: 'invalid sequence or time' };
  if (p.boot !== undefined && !integer(p.boot)) return { kind: 'error', reason: 'invalid boot id' };
  if (p.type === 'hello') {
    if (p.chip !== 'ESP32-C6' || typeof p.firmwareVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(p.firmwareVersion)
      || !integer(p.bins, 1) || (p.bins as number) > 64) return { kind: 'error', reason: 'invalid hello' };
    return { kind: 'packet', packet: p as HelloPacket };
  }
  if (p.type === 'status') {
    if (!['connected', 'connecting', 'disconnected', 'unconfigured'].includes(String(p.wifi))
      || !rssi(p.rssi) || !integer(p.channel) || (p.channel as number) > 14
      || typeof p.csiEnabled !== 'boolean' || typeof p.firmwareVersion !== 'string'
      || !/^\d+\.\d+\.\d+$/.test(p.firmwareVersion)
      || !integer(p.csiPackets) || !integer(p.dropped) || !optionalMetric(p.pps)) {
      return { kind: 'error', reason: 'invalid status' };
    }
    return { kind: 'packet', packet: p as StatusPacket };
  }
  if (p.type === 'csi_features') {
    if (!integer(p.csiPackets) || !integer(p.windowPackets, 1) || !integer(p.dropped)
      || !rssi(p.rssi) || !integer(p.channel, 1) || (p.channel as number) > 14
      || !integer(p.csiLen, 1) || !Array.isArray(p.amplitude)
      || p.amplitude.length < 4 || p.amplitude.length > 64
      || !p.amplitude.every((n: unknown) => integer(n) && (n as number) <= 65535)
      || !optionalMetric(p.pps) || !optionalMetric(p.amplitudeMean) || !optionalMetric(p.amplitudeVariance)
      || (p.jitter !== undefined && !(optionalMetric(p.jitter) && (p.jitter as number) <= 2))
      || (p.jitterSlow !== undefined && !(optionalMetric(p.jitterSlow) && (p.jitterSlow as number) <= 2))) {
      return { kind: 'error', reason: 'invalid CSI features' };
    }
    return { kind: 'packet', packet: p as CsiPacket };
  }
  return { kind: 'error', reason: 'missing packet type' };
}

/** Handles UTF-8 split across reads, CRLF, and a bounded partial line. */
export class SerialLineDecoder {
  private decoder = new TextDecoder();
  private pending = '';
  private discard = false;

  push(bytes: Uint8Array): { lines: string[]; overflow: number } {
    const text = this.decoder.decode(bytes, { stream: true });
    const lines: string[] = [];
    let overflow = 0;
    for (const char of text) {
      if (char === '\n') {
        if (!this.discard && this.pending) lines.push(this.pending.replace(/\r$/, ''));
        this.pending = '';
        this.discard = false;
      } else if (!this.discard) {
        this.pending += char;
        if (this.pending.length > MAX_SERIAL_LINE_BYTES) {
          this.pending = '';
          this.discard = true;
          ++overflow;
        }
      }
    }
    return { lines, overflow };
  }

  reset() { this.decoder = new TextDecoder(); this.pending = ''; this.discard = false; }
}

/** Board uptime going back by more than this means the board rebooted. */
const REBOOT_TIME_STEP_MS = 5_000;

export class PacketSequence {
  private last: number | null = null;
  private lastTimeMs: number | null = null;
  private boot: number | null = null;
  accept(packet: WifiProtocolPacket): boolean {
    // A reboot restarts both counters. Over the network the board's hello is
    // usually never seen, so a large step back in uptime starts a new epoch too,
    // and so does a new boot id from firmware that sends one.
    const boot = packet.boot ?? null;
    const rebooted = boot !== this.boot && this.last !== null
      || this.lastTimeMs !== null && packet.timeMs + REBOOT_TIME_STEP_MS < this.lastTimeMs;
    this.boot = boot;
    if (packet.type === 'hello' || rebooted) {
      this.last = packet.seq;
      this.lastTimeMs = packet.timeMs;
      return true;
    }
    if (this.last !== null && packet.seq <= this.last) return false;
    this.last = packet.seq;
    this.lastTimeMs = packet.timeMs;
    return true;
  }
  reset() { this.last = null; this.lastTimeMs = null; this.boot = null; }
}

/** A stored batch this much older than the board's last post is backlog from an
 * earlier viewing (batches live ten minutes on the server), not live data. */
export const REMOTE_BACKLOG_MS = 10_000;
/** Largest uptime gap one packet may put between itself and the next when a
 * poll is laid out on this clock; anything bigger is a reboot or a hole. */
const MAX_REMOTE_STEP_MS = 5_000;

export type RemoteBatch = Readonly<{ id: number; receivedAt: number; lines: readonly string[] }>;
export type ScheduledPacket = Readonly<{ packet: WifiProtocolPacket; at: number }>;

/**
 * Lays one poll of server batches out on this browser's clock.
 *
 * The newest packet lands at `arrivedAt` and each earlier one sits back by the
 * uptime the board measured between them, across the whole poll rather than per
 * batch: per batch, two batches fetched together both "ended now" and time ran
 * backwards between them. Batches stored long before the board's last post
 * (`lastSeenAt`, the server's clock like `receivedAt`) are skipped, so reopening
 * the dashboard does not replay the previous viewing as if it were happening.
 */
export function scheduleRemoteBatches(
  batches: readonly RemoteBatch[],
  lastSeenAt: number | null,
  arrivedAt: number,
  notBefore = Number.NEGATIVE_INFINITY,
): ScheduledPacket[] {
  const reference = lastSeenAt ?? Math.max(...batches.map(batch => batch.receivedAt));
  const packets = batches
    .filter(batch => reference - batch.receivedAt <= REMOTE_BACKLOG_MS)
    .flatMap(batch => batch.lines.map(line => parseWifiProtocolLine(line)))
    .flatMap(result => result.kind === 'packet' ? [result.packet] : []);
  const scheduled: ScheduledPacket[] = [];
  let at = arrivedAt;
  for (let index = packets.length - 1; index >= 0; index -= 1) {
    if (index < packets.length - 1) {
      const step = packets[index + 1].timeMs - packets[index].timeMs;
      at -= Math.min(Math.max(step, 0), MAX_REMOTE_STEP_MS);
    }
    scheduled.push({ packet: packets[index], at: Math.max(at, notBefore) });
  }
  return scheduled.reverse();
}
