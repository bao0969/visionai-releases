// Offline full-rate adapter. Input is the desk converter's mapped JSONL:
// {boot: inferred clock epoch, at: epoch ms, packet: protocol csi_features}.
// node --experimental-strip-types scripts/replay-wifi-engine-auto.ts [mapped.jsonl|-]
// No database, serial, labels, explicit-empty reference, or server credentials.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { WifiSensingEngine } from '../app/wifi-sensing-engine.ts';
import { parseWifiProtocolLine } from '../app/wifi-sensing-protocol.ts';

async function main() {
  if (process.argv.length > 3) throw new Error('usage: replay-wifi-engine-auto.ts [mapped.jsonl|-]');
  const path = process.argv[2] ?? '-';
  const input = createInterface({ input: path === '-' ? process.stdin : createReadStream(path), crlfDelay: Infinity });
  const engine = new WifiSensingEngine();
  let last: { boot: number; at: number; timeMs: number; seq: number } | null = null;
  for await (const line of input) {
    if (!line.trim()) continue;
    let value: unknown;
    try { value = JSON.parse(line); } catch { throw new Error('invalid mapped JSONL'); }
    if (!value || typeof value !== 'object') throw new Error('invalid mapped report');
    const row = value as Record<string, unknown>;
    if (!Number.isSafeInteger(row.boot) || (row.boot as number) < 0
      || !Number.isSafeInteger(row.at) || (row.at as number) <= 0) throw new Error('invalid mapped clock');
    const parsed = parseWifiProtocolLine(JSON.stringify(row.packet));
    if (parsed.kind !== 'packet' || parsed.packet.type !== 'csi_features') throw new Error('invalid CSI report');
    const packet = parsed.packet;
    const boot = row.boot as number;
    const at = row.at as number;
    if (last && (at <= last.at || boot < last.boot
      || (boot === last.boot && (packet.seq <= last.seq || packet.timeMs <= last.timeMs)))) {
      throw new Error('mapped reports must be unique and chronological within each clock epoch');
    }
    // Same engine calls/gap threshold as runMonitor(), with offline min-latency
    // timestamps supplied by Python. Preserve the baseline across reboot/gaps.
    if (!last || boot !== last.boot || packet.timeMs - last.timeMs > 1_500) engine.breakContinuity();
    if (!engine.getBaseline() && !engine.isCalibrating()) engine.startCalibration(at);
    const reading = engine.ingest(packet, at);
    const output = JSON.stringify({ boot, at, seq: packet.seq, timeMs: packet.timeMs,
      state: reading.state, presence: reading.presence, motion: reading.motion,
      calibrated: engine.getBaseline() !== null, refinements: engine.autoRefinements() });
    if (!process.stdout.write(output + '\n')) {
      await new Promise<void>(resolve => process.stdout.once('drain', resolve));
    }
    last = { boot, at, seq: packet.seq, timeMs: packet.timeMs };
  }
}

main().catch(() => {
  // Do not echo recorder content or exception paths into reports/logs.
  console.error('Automatic engine replay failed: invalid input, clock order, or unreadable file.');
  process.exitCode = 1;
});
