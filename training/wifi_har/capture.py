"""Reconnectable CSI-only USB collection. No automatic labels, PC input or screen.

python -m training.wifi_har.capture --out <outside-repo-directory>
Auto selects a single Espressif native USB 303a:1001 port, or --port COMn.
No commands are sent; DTR/RTS stay low. A busy port is retried. Create STOP in
the output directory to stop. Stops before the configurable 5 GiB default cap.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import re
import time

from .home_train import write_json
from .site_trial import _packet

FIELDS = {"type", "protocolVersion", "seq", "timeMs", "boot", "chip", "firmwareVersion", "bins",
          "wifi", "rssi", "channel", "csiEnabled", "csiPackets", "dropped", "windowPackets",
          "csiLen", "amplitude", "pps", "amplitudeMean", "amplitudeVariance", "jitter", "jitterSlow"}


def sanitized(line):
    packet = _packet(line)
    if packet is None:
        return None
    if "firmwareVersion" in packet and not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?", packet["firmwareVersion"]):
        raise ValueError("unknown firmware version format")
    return json.dumps({k: v for k, v in packet.items() if k in FIELDS}, separators=(",", ":"), allow_nan=False)


def choose_port(ports):
    candidates = [p.device for p in ports if p.vid == 0x303A and p.pid == 0x1001]
    return candidates[0] if len(candidates) == 1 else None


def radio_diagnostics(line):
    """Only firmware counters/error names, never raw diagnostic text/IP/SSID."""
    if not line.startswith("# csi "):
        return None
    keys = {"rx_cb", "config", "promiscuous", "enable", "ping_ok", "ping_timeout",
            "callbacks", "other_source", "near_ap", "locked", "recoveries",
            "serial_short", "serial_lost"}
    result = {}
    for key, value in re.findall(r"\b([a-z_]+)=([A-Za-z0-9_]+)", line):
        if key in keys:
            result[key] = int(value) if value.isdigit() else value
    formats = re.search(r"\bformats=(\d+(?:/\d+){7})\b", line)
    if formats:
        result["formats"] = [int(v) for v in formats.group(1).split("/")]
    return result or None


def uplink_diagnostics(line):
    """Verify pairing/HTTP health without retaining device ids or addresses."""
    if not line.startswith("# uplink "):
        return None
    result = {}
    for key in ("paired", "active"):
        match = re.search(r"(?:^| )" + key + r"=(yes|no)(?= |$)", line)
        if match:
            result[key] = match[1] == "yes"
    for key in ("interval_ms", "ok", "fail", "last_http"):
        match = re.search(r"(?:^| )" + key + r"=(-?[0-9]+)(?= |$)", line)
        if match:
            result[key] = int(match[1])
    return result or None


def scan_diagnostics(line):
    """Only channel/RSSI of configured-network matches, without identifiers."""
    header = re.match(r"^# scan networks=([0-9]+) configured_ssid(?: |$)", line)
    if not header:
        return None
    matches = [{"channel": int(channel), "rssi": int(rssi)}
               for channel, rssi in re.findall(r"\bchannel=([0-9]+) rssi=(-?[0-9]+)(?= |$)", line)
               if 1 <= int(channel) <= 14 and -120 <= int(rssi) <= 0]
    return {"visible_networks": int(header[1]), "configured_matches": matches}


class LineFramer:
    """Serial read timeout is a fragment, not the end of a JSON packet."""
    def __init__(self):
        self.pending = bytearray()
        self.discarding = False
        self.dropped = 0

    def feed(self, fragment):
        complete = fragment.endswith(b"\n")
        if self.discarding:
            self.discarding = not complete
            return None
        if len(self.pending) + len(fragment) > 2048:
            self.pending.clear()
            self.discarding = not complete
            self.dropped += 1
            return None
        self.pending.extend(fragment)
        if not complete:
            return None
        result = bytes(self.pending)
        self.pending.clear()
        return result


def main():
    import serial
    from serial.tools.list_ports import comports
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--port")
    p.add_argument("--max-gib", type=float, default=5.)
    args = p.parse_args()
    if not math.isfinite(args.max_gib) or args.max_gib <= 0:
        p.error("--max-gib must be finite and positive")
    args.out.mkdir(parents=True, exist_ok=True)
    lock = args.out / "capture.lock"
    descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    os.write(descriptor, str(os.getpid()).encode())
    os.close(descriptor)
    link, stream, hour = None, None, None
    framer = LineFramer()
    accepted, invalid, frames = 0, 0, 0
    reasons = Counter()
    last_diagnostic = None
    last_uplink = None
    last_scan = None
    last_data, last_csi = None, None
    last_status, last_disk_check = 0., 0.
    state, disk_bytes = "waiting_for_board", 0
    status_path = args.out / "capture-status.json"

    def status():
        effective_state = state
        if link is not None and state == "receiving" and (last_csi is None or time.time() * 1000 - last_csi > 5000):
            effective_state = "signal_missing"
        write_json(status_path, {"pid": os.getpid(), "state": effective_state,
            "updated_at_utc": datetime.now(timezone.utc).isoformat(), "accepted_packets": accepted,
            "csi_reports": frames, "invalid_lines": invalid, "last_data_epoch_ms": last_data,
            "last_csi_epoch_ms": last_csi,
            "invalid_reasons": dict(reasons), "radio_diagnostics": last_diagnostic,
            "uplink_diagnostics": last_uplink,
            "scan_diagnostics": last_scan,
            "disk_bytes_at_last_check": disk_bytes, "label_source": "none",
            "missing_signal": "unknown, never empty", "capture": "CSI only; no PC input/screen"})

    try:
        while not (args.out / "STOP").exists():
            now = time.monotonic()
            if now - last_disk_check >= 60 or not last_disk_check:
                disk_bytes = sum(f.stat().st_size for f in args.out.glob("serial-*.jsonl"))
                last_disk_check = now
                if disk_bytes >= args.max_gib * 1024 ** 3:
                    state = "storage_limit"
                    break
            if link is None:
                port = args.port or choose_port(comports())
                if port:
                    try:
                        link = serial.Serial(port=None, baudrate=115200, timeout=1)
                        link.port = port
                        link.dtr = link.rts = False
                        link.open()
                        framer = LineFramer()
                        state = "connected_waiting_for_valid_csi"
                    except (serial.SerialException, OSError):
                        if link:
                            link.close()
                        link = None
                        state = "port_busy_or_unavailable"
                else:
                    state = "waiting_for_board"
                if link is None:
                    status()
                    time.sleep(10)
                    continue
            try:
                raw = link.read_until(b"\n", size=2049)
            except (serial.SerialException, OSError):
                link.close()
                link = None
                state = "waiting_for_board"
                continue
            if raw:
                dropped_before = framer.dropped
                raw = framer.feed(raw)
                if framer.dropped != dropped_before:
                    invalid += 1
                    reasons["oversized protocol line"] += 1
            if raw:
                try:
                    line = raw.decode("utf-8").strip()
                    diagnostic = radio_diagnostics(line)
                    if diagnostic:
                        last_diagnostic = {"host": int(time.time() * 1000), **diagnostic}
                        with (args.out / "radio-diagnostics.jsonl").open("a", encoding="utf-8") as radio:
                            radio.write(json.dumps(last_diagnostic) + "\n")
                    uplink = uplink_diagnostics(line)
                    if uplink:
                        last_uplink = {"host": int(time.time() * 1000), **uplink}
                        with (args.out / "uplink-diagnostics.jsonl").open("a", encoding="utf-8") as health:
                            health.write(json.dumps(last_uplink) + "\n")
                    scan = scan_diagnostics(line)
                    if scan:
                        last_scan = {"host": int(time.time() * 1000), **scan}
                        with (args.out / "scan-diagnostics.jsonl").open("a", encoding="utf-8") as radio_scan:
                            radio_scan.write(json.dumps(last_scan) + "\n")
                    value = sanitized(line)
                    if value:
                        current = time.strftime("%Y%m%d-%H")
                        if current != hour:
                            if stream:
                                stream.close()
                            hour = current
                            stream = (args.out / f"serial-{hour}.jsonl").open("a", encoding="utf-8")
                        last_data = int(time.time() * 1000)
                        stream.write(json.dumps({"host": last_data, "line": value}, separators=(",", ":")) + "\n")
                        stream.flush()
                        accepted += 1
                        if json.loads(value)["type"] == "csi_features":
                            frames += 1
                            last_csi = last_data
                            state = "receiving"
                except (ValueError, UnicodeError) as error:
                    invalid += 1
                    if isinstance(error, json.JSONDecodeError):
                        reasons["malformed_json"] += 1
                    elif isinstance(error, UnicodeError):
                        reasons["invalid_utf8"] += 1
                    else:
                        reasons[str(error)] += 1  # our bounded validators' constant messages
            if now - last_status >= 15:
                status()
                last_status = now
    finally:
        if stream:
            stream.close()
        if link:
            link.close()
        if state != "storage_limit":
            state = "stopped"
        status()
        lock.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
