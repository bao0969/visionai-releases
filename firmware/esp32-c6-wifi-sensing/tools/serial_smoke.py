"""Read live protocol frames without printing credentials, MACs, or raw CSI."""

import argparse
import json
import time

import serial


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", default="COM3")
    parser.add_argument("--seconds", type=float, default=8)
    parser.add_argument("--require-csi", action="store_true")
    args = parser.parse_args()
    counts = {"hello": 0, "status": 0, "csi_features": 0, "malformed": 0}
    last_status = None
    last_csi = None
    deadline = time.monotonic() + args.seconds
    with serial.Serial(args.port, 115200, timeout=0.5) as connection:
        while time.monotonic() < deadline:
            raw = connection.readline()
            if not raw.startswith(b"{"):
                continue
            try:
                packet = json.loads(raw)
            except (UnicodeDecodeError, json.JSONDecodeError):
                counts["malformed"] += 1
                continue
            kind = packet.get("type")
            if kind not in counts or packet.get("protocolVersion") != 1:
                counts["malformed"] += 1
                continue
            counts[kind] += 1
            if kind == "status":
                last_status = {
                    "wifi": packet.get("wifi"),
                    "csiEnabled": packet.get("csiEnabled"),
                    "csiPackets": packet.get("csiPackets"),
                    "firmwareVersion": packet.get("firmwareVersion"),
                }
            if kind == "csi_features":
                last_csi = {
                    "csiPackets": packet.get("csiPackets"),
                    "windowPackets": packet.get("windowPackets"),
                    "channel": packet.get("channel"),
                }
    print(json.dumps({"frames": counts, "status": last_status, "csi": last_csi}))
    if counts["status"] == 0 or counts["malformed"]:
        return 1
    if args.require_csi and (counts["csi_features"] == 0 or not last_csi or not last_csi["windowPackets"]):
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
