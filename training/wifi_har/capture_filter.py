"""Stream CSI captures into quality-approved, activity-UNLABELLED windows.

The optional watcher keeps all original CSI. Relative decorrelation bands are
signal descriptors, never empty/still/walking truth or recognition accuracy.
Uses bounded input lines and one 50-report buffer; no sklearn/native install.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import time

import numpy as np

from .site_trial import _packet

IMPLEMENTATION_SHA256 = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
VALIDATOR_SHA256 = hashlib.sha256(Path(_packet.__code__.co_filename).read_bytes()).hexdigest()

BOOTSTRAP = 30
POLICY = {"reports": 50, "maximum_gap_ms": 400, "minimum_support": .95,
          "maximum_delivery_spread_ms": 1500, "boot_warmup_ms": 5000,
          "recovery_guard_ms": 1000, "bootstrap_windows": BOOTSTRAP,
          "minimum_extent_ms": 9800, "maximum_extent_ms": 10200,
          "both_lags_required": True, "window_overlap": False}


def write_json(path, value):
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    temp.replace(path)


class QualityFilter:
    def __init__(self, on_window=None):
        self.on_window = on_window
        self.counts = Counter()
        self.versions, self.statuses = {}, {}
        self.frontiers = {}
        self.block = []
        self.previous = None
        self.session = None
        self.segment = 0
        self.guard_until = 0

    def reset(self, reason):
        self.counts[reason] += 1
        self.counts["discarded_partial_reports"] += len(self.block)
        self.block.clear()
        self.segment += 1

    def feed(self, host, p, source):
        boot = p.get("boot")
        if p["type"] in ("status", "hello"):
            version = p["firmwareVersion"]
            if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?", version):
                self.reset("invalid_version")
                return None
            if self.versions.get(boot, version) != version:
                self.reset("firmware_change")
            self.versions[boot] = version
            if p["type"] == "status":
                self.statuses[boot] = p
            return None
        self.counts["csi_reports"] += 1
        if boot is None:
            self.reset("legacy_without_boot")
            return None
        status = self.statuses.get(boot)
        if (status is None or status["wifi"] != "connected" or not status["csiEnabled"]
                or not 0 <= p["timeMs"] - status["timeMs"] <= 5000):
            self.reset("missing_fresh_connected_status")
            return None
        session = f"{self.versions[boot]}/{boot}/{p['channel']}/{p['csiLen']}"
        if session != self.session:
            self.reset("session_boundary")
            self.session, self.previous, self.guard_until = session, self.frontiers.get(session), 0
        previous = self.previous
        if previous and (p["timeMs"] <= previous["timeMs"] or p["seq"] <= previous["seq"]):
            self.reset("duplicate_or_clock_replay")
            return None  # Do not move the trusted clock backwards.
        self.previous = p
        self.frontiers[session] = p
        if previous and p["timeMs"] - previous["timeMs"] > 400:
            self.reset("radio_or_delivery_gap")
            self.guard_until = p["timeMs"] + 1000
        if previous and (p["dropped"] != previous["dropped"] or p["csiPackets"] < previous["csiPackets"]):
            self.reset("radio_counter_discontinuity")
            self.guard_until = p["timeMs"] + 1000
        if p["timeMs"] < max(5000, self.guard_until):
            self.counts["warmup_reports"] += 1
            return None
        if "jitter" not in p or "jitterSlow" not in p or not any(p["amplitude"]):
            self.reset("missing_lag_or_zero_power")
            return None
        if p["csiLen"] > 768 or p["csiLen"] % 2:
            self.reset("invalid_native_length")
            return None
        self.block.append((host, p, source))
        if len(self.block) < 50:
            return None
        block, self.block = self.block, []
        packets = [row[1] for row in block]
        clock = np.array([row["timeMs"] for row in packets])
        gaps = np.diff(clock)
        extent = int(clock[-1] - clock[0] + 200)
        support = float((np.minimum(gaps, 200).sum() + 200) / extent)
        offsets = [host - row["timeMs"] for host, row, _ in block]
        if (not 9800 <= extent <= 10200 or support < .95 or gaps.max() > 400
                or max(offsets) - min(offsets) > 1500):
            self.counts["rejected_window_timing_or_delivery"] += 1
            return None
        first, last = packets[0], packets[-1]
        # Hash only known numeric CSI fields, never unknown packet properties.
        identity = [[row[k] for k in ("seq", "timeMs", "amplitude", "jitter", "jitterSlow")]
                    for row in packets]
        digest = hashlib.sha256((session + json.dumps(identity, separators=(",", ":"))).encode()).hexdigest()
        self.counts["quality_windows"] += 1
        result = {"id": digest, "session": session, "segment": self.segment,
                "source_first": block[0][2], "source_last": block[-1][2],
                "first_seq": first["seq"], "last_seq": last["seq"],
                "start_ms": first["timeMs"], "end_ms": last["timeMs"],
                "first_host_ms": block[0][0], "last_host_ms": block[-1][0],
                "reports": 50, "support": support, "maximum_gap_ms": int(gaps.max()),
                "rssi_median": float(np.median([p["rssi"] for p in packets])),
                "fast_decorrelation_mean": float(np.mean([p["jitter"] for p in packets])),
                "slow_decorrelation_mean": float(np.mean([p["jitterSlow"] for p in packets])),
                "label": None, "truth_source": "none", "supervised_training_eligible": False}
        if self.on_window is not None:
            self.on_window(result, packets)
        return result


def band(score, bootstrap):
    if len(bootstrap) < BOOTSTRAP:
        return "insufficient_bootstrap"
    low, high = np.quantile(bootstrap, [.25, .75])
    if high - low < .0001:
        return "undifferentiated"
    return "lower_variation" if score <= low else "higher_variation" if score >= high else "middle_variation"


def sources(root):
    return [(p, p.stat().st_size) for p in sorted(root.glob("serial-*.jsonl"))
            if re.fullmatch(r"serial-[0-9]{8}-[0-9]{2}\.jsonl", p.name)]


def run(root, output, *, on_window=None):
    output.mkdir(parents=True, exist_ok=True)
    cleaner = QualityFilter(on_window)
    bootstrap = defaultdict(list)
    source_info = []
    raw_metadata = output / "windows.unclassified.tmp"
    with raw_metadata.open("w", encoding="utf-8") as target:
        for path, limit in sources(root):
            digest, consumed = hashlib.sha256(), 0
            with path.open("rb") as stream:
                while consumed < limit:
                    line = stream.readline(min(8193, limit - consumed))
                    if not line:
                        raise ValueError("source shortened during snapshot")
                    consumed += len(line)
                    digest.update(line)
                    if not line.endswith(b"\n"):
                        cleaner.reset("oversized_or_incomplete_record")
                        # Discard the rest of this record without unbounded reads.
                        while consumed < limit and not line.endswith(b"\n"):
                            line = stream.readline(min(8193, limit - consumed))
                            if not line:
                                raise ValueError("source shortened during snapshot")
                            consumed += len(line)
                            digest.update(line)
                        continue
                    try:
                        row = json.loads(line)
                        host = row["host"]
                        if type(host) not in (int, float) or not math.isfinite(host) or host < 0:
                            raise ValueError("invalid host clock")
                        p = _packet(row["line"])
                    except (ValueError, KeyError, TypeError, UnicodeError):
                        cleaner.reset("invalid_record")
                        continue
                    if p is None:
                        continue
                    candidate = cleaner.feed(host, p, path.name)
                    if candidate:
                        values = bootstrap[candidate["session"]]
                        if len(values) < BOOTSTRAP:
                            values.append(candidate["slow_decorrelation_mean"])
                        target.write(json.dumps(candidate, separators=(",", ":"), allow_nan=False) + "\n")
            source_info.append({"file": path.name, "bytes": consumed, "sha256": digest.hexdigest()})
    groups, seen = Counter(), Counter()
    windows = output / "windows.jsonl.tmp"
    with raw_metadata.open(encoding="utf-8") as source, windows.open("w", encoding="utf-8") as target:
        for line in source:
            row = json.loads(line)
            key = row["session"]
            row["signal_band"] = band(row["slow_decorrelation_mean"], bootstrap[key])
            seen[key] += 1
            row["band_role"] = "bootstrap" if seen[key] <= BOOTSTRAP else "post_bootstrap"
            groups[row["signal_band"]] += 1
            target.write(json.dumps(row, separators=(",", ":"), allow_nan=False) + "\n")
    raw_metadata.unlink()
    windows.replace(output / "windows.jsonl")
    window_hash = hashlib.sha256()
    with (output / "windows.jsonl").open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            window_hash.update(chunk)
    summary = {"version": 1, "updated_at_utc": datetime.now(timezone.utc).isoformat(),
               "implementation_sha256": IMPLEMENTATION_SHA256, "validator_sha256": VALIDATOR_SHA256,
               "sources": source_info, "policy": POLICY, "counts": dict(cleaner.counts),
               "trailing_partial_reports": len(cleaner.block),
               "counter_meaning": "Boundary events and rejected reports overlap; not an accuracy denominator.",
               "signal_bands": dict(groups), "sessions": [
                   {"session": key, "windows": seen[key], "bootstrap_windows": len(values),
                    "q25_q75": np.quantile(values, [.25, .75]).tolist() if len(values) == BOOTSTRAP else None}
                   for key, values in bootstrap.items()],
               "windows_sha256": window_hash.hexdigest(), "supervised_labels_created": 0,
               "recognition_accuracy_measured": False,
               "uses": ["signal-quality analysis", "unlabelled representation research"],
               "meaning": "Relative CSI variation only; never empty/still/walking ground truth."}
    write_json(output / "summary.json", summary)
    return summary


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--watch", action="store_true")
    args = p.parse_args()
    if args.root.resolve() == args.output.resolve():
        p.error("output must be a separate directory")
    args.output.mkdir(parents=True, exist_ok=True)
    lock = args.output / "filter.lock"
    descriptor = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
    with os.fdopen(descriptor, "w") as stream:
        stream.write(str(os.getpid()))
    signature = None
    try:
        while not (args.output / "STOP").exists():
            current = [(str(path), size, path.stat().st_mtime_ns) for path, size in sources(args.root)]
            if current != signature:
                summary = run(args.root, args.output)
                signature = current
            write_json(args.output / "filter-status.json", {
                "pid": os.getpid(), "state": "watching" if args.watch else "complete",
                "updated_at_utc": datetime.now(timezone.utc).isoformat(),
                "quality_windows": summary["counts"].get("quality_windows", 0),
                "supervised_labels_created": 0})
            if not args.watch:
                break
            for _ in range(60):
                if (args.output / "STOP").exists():
                    break
                time.sleep(1)
    finally:
        lock.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
