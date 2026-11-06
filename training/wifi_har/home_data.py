"""Pinned CC BY 4.0 HomeOccupancy intake, without guessing packet cadence.

Source: https://huggingface.co/datasets/gadgadgad/HomeOccupancy
Gad Gad et al., WiFi Sensing-Based Human Activity Recognition For Smart Home
Applications Using Commodity Access Points, 2026. Work means desk work, NOT
walking. File 1 trains, file 2 validates, file 3 is held out per activity.
"""
from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import csv
import hashlib
import json
from pathlib import Path
import time
import urllib.request

import numpy as np

from .data import emulator, normalize_window, sha256

REVISION = "6eda463a036aa3d8b471522fb3d8828a1c2866ee"
BASE = f"https://huggingface.co/datasets/gadgadgad/HomeOccupancy/resolve/{REVISION}/"
HASHES = {
    "empty_1.csv": "749014da69494ae60ac849b1d20ffd4bd836c110a3c4f039bcbd09abfe567f41",
    "empty_2.csv": "05ef3982967594ac40bffa749997e3fe51f9771e44e97a1f155ed151c6ff2268",
    "empty_3.csv": "46aadcf8299eb4e7af3b2ef9106401f860193c925c3bc4408016f06c9eadacdd",
    "sleep_1.csv": "85a0f3876c5b9fe37913a7a40abf4c16afc170fe5aa0e8163e37754e04df8cce",
    "sleep_2.csv": "6b32161afd7d0c6b77dd3adee47aef4037c795dc6ccd90c315820ace93288de3",
    "sleep_3.csv": "10ff28ef74cb83417a01da4a38244e1f40fabec4475631b0fd5aaf45094e3d27",
    "work_1.csv": "62c0ea3ee9e57a6aabab015548f6f8a3459401016affa667d10102bdbb6bcee1",
    "work_2.csv": "e938c41810e95c63cbfac5dc19e884a50cea5fdd09870b0b96b37524bb66d97c",
    "work_3.csv": "367c1b5b690c46d64757453a005d865c8610aee50ae4e8388cb6f9560e165a6d",
}


def partition(filename):
    if filename not in HASHES:
        raise ValueError("unknown source file")
    return {"1": "train", "2": "validation", "3": "test"}[filename[-5]]


def fetch(root, filename):
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    target = root / filename
    expected = HASHES[filename]
    if target.exists() and sha256(target) == expected:
        return target
    partial = target.with_suffix(".part")
    # Bounded ranges avoid full-file proxy buffering on this workstation.
    # Verify Content-Range, byte count AND final publisher SHA-256.
    for attempt in range(3):
        try:
            request = urllib.request.Request(BASE + filename, headers={"Range": "bytes=0-0"})
            with urllib.request.urlopen(request, timeout=60) as source:
                content_range = source.headers.get("Content-Range", "")
                if source.status != 206 or not content_range.startswith("bytes 0-0/"):
                    raise ValueError("server did not honour source range")
                size = int(content_range.split("/")[-1])
                if not 1 <= size <= 200_000_000:
                    raise ValueError("unexpected source size")
            chunks = root / (filename + ".chunks")
            chunks.mkdir(exist_ok=True)
            step = 1024 * 1024

            def chunk(start):
                end = min(size, start + step) - 1
                piece = chunks / str(start)
                if piece.exists() and piece.stat().st_size == end - start + 1:
                    return piece
                req = urllib.request.Request(BASE + filename, headers={"Range": f"bytes={start}-{end}"})
                with urllib.request.urlopen(req, timeout=90) as response:
                    if (response.status != 206 or response.headers.get("Content-Range") !=
                            f"bytes {start}-{end}/{size}"):
                        raise ValueError("source range mismatch")
                    block = response.read(end - start + 2)
                if len(block) != end - start + 1:
                    raise ValueError("truncated source range")
                tmp = piece.with_suffix(".tmp")
                tmp.write_bytes(block)
                tmp.replace(piece)
                return piece

            with ThreadPoolExecutor(max_workers=4) as pool:
                pieces = list(pool.map(chunk, range(0, size, step)))
            with partial.open("wb") as out:
                for piece in pieces:
                    out.write(piece.read_bytes())
            if sha256(partial) != expected:
                for piece in pieces:
                    piece.unlink()
                raise ValueError("source SHA-256 mismatch")
            partial.replace(target)
            for piece in pieces:
                piece.unlink()
            chunks.rmdir()
            print(json.dumps({"downloaded": filename, "bytes": target.stat().st_size,
                              "sha256": expected}), flush=True)
            return target
        except (OSError, ValueError):
            partial.unlink(missing_ok=True)
            if attempt == 2:
                raise
            time.sleep(2)


def read_csv(path, skip_malformed=False):
    """Refuse clock resets/replays; preserve measured microsecond timestamps.

    No MAC, wall-clock, RSSI, gain or filename enters classifier inputs. They
    can identify recording conditions rather than people. Gains are audited.
    """
    frames, ticks, nuisance = [], [], []
    rejected = Counter()
    with Path(path).open(newline="", encoding="utf-8-sig") as stream:
        for row in csv.DictReader(stream):
            if not row or not row.get("type"):
                continue
            try:
                raw = json.loads(row["data"])
                if (None in row or row["type"] != "CSI_DATA" or len(raw) != 128 or
                        int(row["len"]) != 128 or int(row["rx_state"]) != 0 or
                        any(type(v) is not int or not -128 <= v <= 127 for v in raw)):
                    raise ValueError("invalid raw HT20 CSI row")
                tick = int(row["local_timestamp"])
                meta = [int(row[k]) for k in ("rssi", "agc_gain", "fft_gain", "channel")]
                if (not 0 <= tick <= 0xFFFFFFFF or not -120 <= meta[0] <= 0 or
                        not all(0 <= v <= 255 for v in meta[1:3]) or not 1 <= meta[3] <= 14):
                    raise ValueError("out-of-range CSI metadata")
            except (ValueError, TypeError, KeyError):
                if not skip_malformed:
                    raise ValueError("invalid raw HT20 CSI row") from None
                rejected["malformed_rows"] += 1
                continue  # Do not repair I/Q or invent missing timestamps.
            if ticks and tick <= ticks[-1]:
                # UART concatenation can produce a legal uint32 yet jump ~1000s
                # forward for ONE row, immediately returning to the prior clock.
                # Drop only that isolated row when surrounding valid ticks span
                # <=1s. Genuine reset/replay/ambiguous backwards clocks still fail.
                if (skip_malformed and len(ticks) >= 2 and ticks[-2] < tick and
                        tick - ticks[-2] <= 1_000_000 and ticks[-1] - ticks[-2] > 1_000_000):
                    ticks.pop()
                    frames.pop()
                    nuisance.pop()
                    rejected["isolated_clock_spike"] += 1
                else:
                    raise ValueError("non-increasing source clock: split reset/duplicate first")
            ticks.append(tick)
            frames.append(raw)
            nuisance.append(meta)
    if len(ticks) < 2:
        raise ValueError("insufficient CSI rows")
    if sum(rejected.values()) / (len(ticks) + sum(rejected.values())) > .05:
        raise ValueError("over 5% corrupt source rows; source not eligible")
    result = np.asarray(frames, np.int8), np.asarray(ticks, np.int64), np.asarray(nuisance, np.int16)
    return (*result, dict(rejected)) if skip_malformed else result


def report_windows(reports):
    """Exact deployed A representation, no interpolation across missing data."""
    ts = np.asarray([r["timeMs"] for r in reports], np.float64)
    if len(ts) and (not np.isfinite(ts).all() or np.any(np.diff(ts) <= 0)):
        raise ValueError("report clock must increase within one recording")
    rows = np.asarray([[*np.log1p(r["amplitude"]), r.get("jitter", 0),
                        r.get("jitterSlow", 0), float("jitterSlow" in r)] for r in reports], np.float32)
    windows, starts, absolute = [], [], []
    for start in np.arange(5000, ts[-1] - 10000 + 1, 2500) if len(ts) else []:
        i = int(np.searchsorted(ts, start))
        clock = ts[i:i + 50]
        if len(clock) != 50 or clock[-1] >= start + 10000 or np.any(np.diff(clock) > 400):
            continue
        x = rows[i:i + 50]
        windows.append(normalize_window(x, 8))
        # Negative control, never an eligible recognition model.
        absolute.append([float(x[:, :8].mean()), float(x[:, :8].std())])
        starts.append(float(start))
    return (np.asarray(windows, np.float32).reshape(-1, 50, 11),
            np.asarray(starts), np.asarray(absolute, np.float32).reshape(-1, 2))


def prepare(root, filename, cache):
    path = fetch(root, filename)
    cache = Path(cache)
    cache.mkdir(parents=True, exist_ok=True)
    implementation = sha256(Path(__file__)) + sha256(Path(emulator.__file__))
    key = hashlib.sha256((HASHES[filename] + implementation).encode()).hexdigest()
    target = cache / f"{key}.npz"
    if target.exists():
        with np.load(target, allow_pickle=False) as z:
            return {k: z[k] for k in z.files}
    csi, ticks, nuisance, rejected = read_csv(path, skip_malformed=True)
    reports = emulator.emulate(csi, ticks.astype(np.float64) / 1000)
    x, starts, drift = report_windows(reports)
    relative_ms = (ticks - ticks[0]).astype(np.float64) / 1000
    controls = np.asarray([np.median(nuisance[np.searchsorted(relative_ms, s):
        np.searchsorted(relative_ms, s + 10000)], axis=0) for s in starts], np.float32).reshape(-1, 4)
    dt = np.diff(ticks).astype(np.float64) / 1000
    audit = {"file": filename, "partition": partition(filename), "sha256": HASHES[filename],
             "rows": len(ticks), "seconds": float((ticks[-1] - ticks[0]) / 1e6),
             "rejected_rows": rejected,
             "interval_ms_p05_p50_p95": np.percentile(dt, [5, 50, 95]).tolist(),
             "longest_gap_ms": float(dt.max()), "source_first_tick_us": int(ticks[0]),
             "gains_rssi_channel_min": nuisance.min(axis=0).tolist(),
             "gains_rssi_channel_max": nuisance.max(axis=0).tolist(),
             "report_count": len(reports), "windows": len(x),
             "after_130s_windows": int((starts >= 130000).sum())}
    result = {"x": x, "starts": starts, "drift": drift, "nuisance": controls,
              "audit": np.asarray(json.dumps(audit)),
              "report_json": np.asarray([json.dumps(r, separators=(",", ":")) for r in reports])}
    np.savez_compressed(target, **result)
    print(json.dumps(audit), flush=True)
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, required=True)
    p.add_argument("--cache", type=Path, required=True)
    p.add_argument("--split", choices=("development", "test", "all"), default="development")
    args = p.parse_args()
    names = [n for n in HASHES if args.split == "all" or
             (partition(n) == "test") == (args.split == "test")]
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(lambda n: prepare(args.root, n, args.cache), names))


if __name__ == "__main__":
    main()
