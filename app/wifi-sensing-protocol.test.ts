import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PacketSequence, REMOTE_BACKLOG_MS, SerialLineDecoder, parseWifiProtocolLine, scheduleRemoteBatches,
} from './wifi-sensing-protocol.ts';

const hello = '{"type":"hello","protocolVersion":1,"seq":1,"timeMs":0,"chip":"ESP32-C6","firmwareVersion":"0.1.0","bins":8}';
const frame = '{"type":"csi_features","protocolVersion":1,"seq":2,"timeMs":200,"csiPackets":4,"windowPackets":4,"dropped":0,"rssi":-52,"channel":6,"csiLen":128,"amplitude":[400,455,510,565,620,675,730,785]}';
const status = '{"type":"status","protocolVersion":1,"seq":3,"timeMs":1000,"wifi":"connected","rssi":-52,"channel":6,"csiEnabled":true,"firmwareVersion":"0.1.0","csiPackets":4,"dropped":0}';

test('serial line decoder handles partial UTF-8 and CRLF', () => {
  const decoder = new SerialLineDecoder();
  const bytes = new TextEncoder().encode(hello + '\r\n' + frame + '\n');
  assert.deepEqual(decoder.push(bytes.slice(0, 11)).lines, []);
  assert.deepEqual(decoder.push(bytes.slice(11, hello.length + 1)).lines, []);
  const result = decoder.push(bytes.slice(hello.length + 1));
  assert.deepEqual(result.lines, [hello, frame]);
  assert.equal(result.overflow, 0);
});

test('malformed, oversize, and unknown versions are rejected; boot log is ignored', () => {
  assert.equal(parseWifiProtocolLine('I (123) wifi: started').kind, 'log');
  assert.deepEqual(parseWifiProtocolLine('{bad'), { kind: 'error', reason: 'invalid JSON' });
  assert.deepEqual(parseWifiProtocolLine(hello.replace('"protocolVersion":1', '"protocolVersion":2')),
    { kind: 'error', reason: 'unsupported protocol version' });
  assert.equal(parseWifiProtocolLine('{' + 'x'.repeat(3000)).kind, 'error');
  assert.equal(parseWifiProtocolLine(frame.replace('400,455', '400,-1')).kind, 'error');
  assert.equal(parseWifiProtocolLine(status).kind, 'packet');
  assert.equal(parseWifiProtocolLine(status.replace('"firmwareVersion":"0.1.0"', '"firmwareVersion":true')).kind, 'error');
});

test('sequence drops duplicates and resets on firmware hello or reconnect', () => {
  const sequence = new PacketSequence();
  const first = parseWifiProtocolLine(hello);
  const second = parseWifiProtocolLine(frame);
  assert.equal(first.kind, 'packet');
  assert.equal(second.kind, 'packet');
  if (first.kind !== 'packet' || second.kind !== 'packet') return;
  assert.equal(sequence.accept(first.packet), true);
  assert.equal(sequence.accept(second.packet), true);
  assert.equal(sequence.accept(second.packet), false);
  sequence.reset();
  assert.equal(sequence.accept(second.packet), true);
  assert.equal(sequence.accept(first.packet), true);
});

test('decoder bounds corrupt partial packets and recovers at next newline', () => {
  const decoder = new SerialLineDecoder();
  assert.equal(decoder.push(new TextEncoder().encode('x'.repeat(3000))).overflow, 1);
  assert.deepEqual(decoder.push(new TextEncoder().encode('\n' + hello + '\n')).lines, [hello]);
  decoder.reset();
  assert.deepEqual(decoder.push(new TextEncoder().encode(frame + '\n')).lines, [frame]);
});

// Lines in the exact shape the Arduino firmware (firmware/esp32c6-csi-arduino) prints.
const arduinoHello = '{"type":"hello","protocolVersion":1,"seq":1,"timeMs":312,"chip":"ESP32-C6","firmwareVersion":"0.2.0","firmware":"arduino-csi","bins":8,"core":"3.3.12","idf":"v5.5.5"}';
const arduinoStatus = '{"type":"status","protocolVersion":1,"seq":2,"timeMs":1312,"wifi":"connected","rssi":-48,"channel":6,"csiEnabled":true,"firmwareVersion":"0.2.0","csiPackets":57,"dropped":0,"pps":31}';
const arduinoFrame = '{"type":"csi_features","protocolVersion":1,"seq":3,"timeMs":1512,"csiPackets":63,"windowPackets":6,"dropped":0,"rssi":-48,"channel":6,"csiLen":128,"pps":30,"amplitudeMean":212.4,"amplitudeVariance":38.9,"amplitude":[120,180,240,260,250,230,190,140]}';

test('Arduino firmware hello, status and csi_features parse with their extra fields', () => {
  const hello = parseWifiProtocolLine(arduinoHello);
  const status = parseWifiProtocolLine(arduinoStatus);
  const frame = parseWifiProtocolLine(arduinoFrame);
  assert.equal(hello.kind, 'packet');
  assert.equal(status.kind === 'packet' && status.packet.type === 'status' && status.packet.pps, 31);
  assert.equal(frame.kind, 'packet');
  if (frame.kind !== 'packet' || frame.packet.type !== 'csi_features') return;
  assert.equal(frame.packet.amplitudeMean, 212.4);
  assert.equal(frame.packet.amplitudeVariance, 38.9);
  assert.equal(frame.packet.pps, 30);
});

test('firmware without the optional window features still parses', () => {
  const result = parseWifiProtocolLine(frame);
  assert.equal(result.kind === 'packet' && result.packet.type === 'csi_features' && result.packet.amplitudeMean, undefined);
});

test('optional features must be finite and non-negative', () => {
  assert.deepEqual(parseWifiProtocolLine(arduinoFrame.replace('"amplitudeVariance":38.9', '"amplitudeVariance":-1')),
    { kind: 'error', reason: 'invalid CSI features' });
  assert.deepEqual(parseWifiProtocolLine(arduinoFrame.replace('"amplitudeMean":212.4', '"amplitudeMean":"212"')),
    { kind: 'error', reason: 'invalid CSI features' });
  assert.deepEqual(parseWifiProtocolLine(arduinoStatus.replace('"pps":31', '"pps":null')),
    { kind: 'error', reason: 'invalid status' });
});

test('unknown message types are ignored, a missing type is an error', () => {
  assert.deepEqual(parseWifiProtocolLine('{"type":"debug","value":1}'), { kind: 'ignored', type: 'debug' });
  assert.deepEqual(parseWifiProtocolLine('{"type":"csi_raw","protocolVersion":2}'), { kind: 'ignored', type: 'csi_raw' });
  assert.deepEqual(parseWifiProtocolLine('{"protocolVersion":1,"seq":1,"timeMs":0}'),
    { kind: 'error', reason: 'missing packet type' });
});

test('a protocol version mismatch on a known type is reported', () => {
  assert.deepEqual(parseWifiProtocolLine(arduinoStatus.replace('"protocolVersion":1', '"protocolVersion":2')),
    { kind: 'error', reason: 'unsupported protocol version' });
});

test('firmware diagnostics and ESP-ROM boot lines are logs, not packets', () => {
  assert.equal(parseWifiProtocolLine('# csi_config=ESP_OK').kind, 'log');
  assert.equal(parseWifiProtocolLine('ESP-ROM:esp32c6-20220919').kind, 'log');
});

test('decoder reassembles Arduino lines split at arbitrary byte boundaries', () => {
  const decoder = new SerialLineDecoder();
  const stream = new TextEncoder().encode(`# wifi got ip\r\n${arduinoStatus}\r\n${arduinoFrame}\r\n`);
  const lines: string[] = [];
  for (let offset = 0; offset < stream.length; offset += 7) lines.push(...decoder.push(stream.slice(offset, offset + 7)).lines);
  assert.deepEqual(lines, ['# wifi got ip', arduinoStatus, arduinoFrame]);
});

test('a line cut off by a USB reconnect is dropped by reset, not glued to the next line', () => {
  const decoder = new SerialLineDecoder();
  decoder.push(new TextEncoder().encode(arduinoFrame.slice(0, 40)));
  decoder.reset();
  assert.deepEqual(decoder.push(new TextEncoder().encode(arduinoStatus + '\n')).lines, [arduinoStatus]);
});

test('jitter is optional, and when present must lie in 0..2', () => {
  const withJitter = arduinoFrame.replace('"amplitude":', '"jitter":0.0123,"amplitude":');
  const ok = parseWifiProtocolLine(withJitter);
  assert.equal(ok.kind === 'packet' && ok.packet.type === 'csi_features' && ok.packet.jitter, 0.0123);
  assert.equal(parseWifiProtocolLine(withJitter.replace('0.0123', '2.5')).kind, 'error');
  assert.equal(parseWifiProtocolLine(withJitter.replace('0.0123', '-0.1')).kind, 'error');
});

test('jitterSlow is optional and bounded like jitter', () => {
  const line = arduinoFrame.replace('"amplitude":', '"jitter":0.03,"jitterSlow":0.21,"amplitude":');
  const ok = parseWifiProtocolLine(line);
  assert.equal(ok.kind === 'packet' && ok.packet.type === 'csi_features' && ok.packet.jitterSlow, 0.21);
  assert.equal(parseWifiProtocolLine(line.replace('0.21', '3')).kind, 'error');
});

test('a reboot seen only as uptime going back starts a new sequence epoch', () => {
  const sequence = new PacketSequence();
  const late = parseWifiProtocolLine(arduinoStatus.replace('"seq":2,"timeMs":1312', '"seq":900,"timeMs":180000'));
  const replay = parseWifiProtocolLine(arduinoStatus.replace('"seq":2,"timeMs":1312', '"seq":899,"timeMs":179800'));
  const rebooted = parseWifiProtocolLine(arduinoStatus);
  assert.ok(late.kind === 'packet' && replay.kind === 'packet' && rebooted.kind === 'packet');
  if (late.kind !== 'packet' || replay.kind !== 'packet' || rebooted.kind !== 'packet') return;
  assert.equal(sequence.accept(late.packet), true);
  assert.equal(sequence.accept(replay.packet), false, 'a stale duplicate is still dropped');
  assert.equal(sequence.accept(rebooted.packet), true, 'seq 2 after uptime 180 s -> 1.3 s is a reboot');
});

const csiAt = (seq: number, timeMs: number) => JSON.stringify({
  type: 'csi_features', protocolVersion: 1, seq, timeMs, csiPackets: seq, windowPackets: 4, dropped: 0,
  rssi: -52, channel: 6, csiLen: 128, amplitude: [400, 455, 510, 565, 620, 675, 730, 785],
});

test('two remote batches in one poll keep the board spacing and never run backwards', () => {
  const batches = [
    { id: 1, receivedAt: 100_000, lines: [csiAt(1, 0), csiAt(2, 1_000)] },
    { id: 2, receivedAt: 102_000, lines: [csiAt(3, 2_000), csiAt(4, 3_000)] },
  ];
  const stamped = scheduleRemoteBatches(batches, 102_000, 50_000);
  assert.deepEqual(stamped.map(item => item.packet.seq), [1, 2, 3, 4]);
  assert.deepEqual(stamped.map(item => item.at), [47_000, 48_000, 49_000, 50_000]);
});

test('reopening the dashboard does not replay the previous viewing as live data', () => {
  const lastSeenAt = 600_000;
  const batches = [
    { id: 7, receivedAt: lastSeenAt - REMOTE_BACKLOG_MS - 60_000, lines: [csiAt(10, 5_000)] },
    { id: 8, receivedAt: lastSeenAt - REMOTE_BACKLOG_MS - 58_000, lines: [csiAt(11, 7_000)] },
    { id: 9, receivedAt: lastSeenAt, lines: [csiAt(70, 300_000)] },
  ];
  const stamped = scheduleRemoteBatches(batches, lastSeenAt, 1_000);
  assert.deepEqual(stamped.map(item => item.packet.seq), [70]);
  assert.equal(stamped[0].at, 1_000);
});

test('a reboot inside one poll and the previous poll never make time go backwards', () => {
  const batches = [
    { id: 1, receivedAt: 10_000, lines: [csiAt(500, 900_000), csiAt(1, 200), csiAt(2, 400)] },
  ];
  const stamped = scheduleRemoteBatches(batches, 10_000, 20_000, 19_900);
  const times = stamped.map(item => item.at);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  assert.ok(times.every(at => at >= 19_900 && at <= 20_000));
});

/** Firmware 0.6.2 puts its boot id right after the protocol version. */
const withBoot = (line: string, boot: unknown) => line.replace('"protocolVersion":1,', `"protocolVersion":1,"boot":${JSON.stringify(boot)},`);

test('firmware 0.6.2 boot ids parse on hello, status and csi_features; older lines still parse without one', () => {
  for (const line of [arduinoHello, arduinoStatus, arduinoFrame]) {
    const result = parseWifiProtocolLine(withBoot(line, 4_294_967_295));
    assert.equal(result.kind === 'packet' && result.packet.boot, 4_294_967_295);
    const old = parseWifiProtocolLine(line);
    assert.equal(old.kind, 'packet');
    assert.equal(old.kind === 'packet' && old.packet.boot, undefined);
  }
  assert.equal(parseWifiProtocolLine(withBoot(arduinoFrame, 0)).kind, 'packet');
});

test('a boot id must be a non-negative safe integer', () => {
  for (const bad of [-1, 1.5, '7', null, 2 ** 53, true]) {
    for (const line of [arduinoHello, arduinoStatus, arduinoFrame]) {
      assert.deepEqual(parseWifiProtocolLine(withBoot(line, bad)), { kind: 'error', reason: 'invalid boot id' }, `${bad}`);
    }
  }
});

test('a new boot id starts a new sequence epoch even when uptime did not go back', () => {
  const sequence = new PacketSequence();
  const packet = (boot: number, seq: number, timeMs: number) => {
    const result = parseWifiProtocolLine(withBoot(csiAt(seq, timeMs), boot));
    assert.equal(result.kind, 'packet');
    return (result as Extract<typeof result, { kind: 'packet' }>).packet;
  };
  assert.equal(sequence.accept(packet(7, 50, 10_000)), true);
  assert.equal(sequence.accept(packet(7, 50, 10_000)), false, 'the same boot and seq is a duplicate');
  // Rebooted and back online at a similar uptime: the counters alone look like a replay.
  assert.equal(sequence.accept(packet(9, 40, 9_000)), true);
  assert.equal(sequence.accept(packet(9, 41, 9_200)), true);
  assert.equal(sequence.accept(packet(9, 41, 9_200)), false);
});
