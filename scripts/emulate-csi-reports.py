#!/usr/bin/env python
"""Turn raw ESP32 CSI recordings into the csi_features lines firmware 0.6 sends.

This lets the browser engine (app/wifi-sensing-engine.ts) be scored on public,
labelled recordings from other rooms and boards instead of only the one office
the project's own captures come from. It mirrors
firmware/esp32c6-csi-arduino/esp32c6-csi-arduino.ino:

- per-frame subcarrier power I^2 + Q^2 (component order does not matter);
  HE20 buffers (256 pairs) keep only the trusted pairs 6-126 and 130-195,
  shorter buffers are used whole, like the firmware;
- `jitter` / `jitterSlow`: 1 - Pearson r against the newest frame at least
  150 / 300 ms older, from a 24-frame ring, skipped when that frame is more
  than four lags old;
- one report every 200 ms with the window's mean amplitude per 8 bins and the
  mean jitter values.

The firmware sees ~45 frames/s (25 ms gateway ping). Recordings captured faster
are thinned to one frame per `--min-frame-ms` first, otherwise a 24-frame ring
spans less than the 300 ms slow lag and `jitterSlow` never appears.

Input: espectre-format .npz (csi_data int8 [frames, 2*subcarriers],
device_ticks_us) — https://github.com/francescopace/espectre/tree/main/data.
Output: one JSON line per report, `timeMs` relative to the first frame.

    python scripts/emulate-csi-reports.py recording.npz > reports.log
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

BINS = 8
REPORT_MS = 200
FAST_LAG_MS = 150
SLOW_LAG_MS = 300
RING_FRAMES = 24


def trusted_pairs(pairs: int) -> np.ndarray:
    if pairs != 256:
        return np.arange(pairs)
    return np.concatenate([np.arange(6, 127), np.arange(130, 196)])


def decorrelation(x: np.ndarray, y: np.ndarray) -> float:
    """1 - Pearson r, or -1 when either vector is flat (as the firmware does)."""
    x = x.astype(np.float64)
    y = y.astype(np.float64)
    dx, dy = x - x.mean(), y - y.mean()
    vx, vy = float(dx @ dx), float(dy @ dy)
    if vx <= 0 or vy <= 0:
        return -1.0
    return 1.0 - float(dx @ dy) / np.sqrt(vx * vy)


def frame_powers(csi: np.ndarray) -> np.ndarray:
    pairs = csi.shape[1] // 2
    values = csi[:, : 2 * pairs].astype(np.int32).reshape(len(csi), pairs, 2)
    power = (values ** 2).sum(axis=2)
    return np.minimum(power[:, trusted_pairs(pairs)], 65535)


def thin(times_ms: np.ndarray, min_frame_ms: float) -> np.ndarray:
    keep, last = [], -np.inf
    for index, t in enumerate(times_ms):
        if t - last >= min_frame_ms:
            keep.append(index)
            last = t
    return np.asarray(keep, dtype=int)


def emulate(csi: np.ndarray, times_ms: np.ndarray, min_frame_ms: float = 22.0):
    order = np.argsort(times_ms, kind="stable")
    csi, times_ms = csi[order], times_ms[order] - times_ms[order][0]
    index = thin(times_ms, min_frame_ms)
    power, times_ms = frame_powers(csi[index]), times_ms[index]
    trusted = power.shape[1]
    bins = (np.arange(trusted) * BINS) // trusted

    ring: list[tuple[float, np.ndarray]] = []
    window: list[dict] = []
    reports, seq, next_report = [], 0, REPORT_MS

    def reference(now: float, lag: float):
        for t, p in reversed(ring):
            age = now - t
            if age >= lag:
                return p if age <= 4 * lag else None
        return None

    def flush(now: float):
        nonlocal seq
        if not window:
            return
        seq += 1
        amplitude = np.mean([w["amplitude"] for w in window], axis=0)
        report = {"type": "csi_features", "protocolVersion": 1, "seq": seq, "timeMs": int(now),
                  "csiPackets": int(seq * 10), "windowPackets": len(window), "dropped": 0, "rssi": -50,
                  "channel": 6, "csiLen": int(csi.shape[1]),
                  "amplitude": [int(min(65535, round(a))) for a in amplitude]}
        for key in ("jitter", "jitterSlow"):
            values = [w[key] for w in window if w[key] >= 0]
            if values:
                report[key] = round(float(np.mean(values)), 5)
        reports.append(report)
        window.clear()

    for t, p in zip(times_ms, power, strict=True):
        while t >= next_report:
            flush(next_report)
            next_report += REPORT_MS
        fast, slow = reference(t, FAST_LAG_MS), reference(t, SLOW_LAG_MS)
        amplitude = np.bincount(bins, weights=p, minlength=BINS) / np.maximum(np.bincount(bins, minlength=BINS), 1)
        window.append({"amplitude": amplitude,
                       "jitter": -1.0 if fast is None else decorrelation(p, fast),
                       "jitterSlow": -1.0 if slow is None else decorrelation(p, slow)})
        ring.append((t, p))
        if len(ring) > RING_FRAMES:
            ring.pop(0)
    flush(next_report)
    return reports


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("recording", type=Path)
    parser.add_argument("--min-frame-ms", type=float, default=22.0)
    args = parser.parse_args(argv)
    data = np.load(args.recording, allow_pickle=False)
    times_ms = data["device_ticks_us"].astype(np.float64) / 1000.0
    for report in emulate(data["csi_data"], times_ms, args.min_frame_ms):
        sys.stdout.write(json.dumps(report, separators=(",", ":")) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
