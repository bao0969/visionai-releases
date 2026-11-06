"""CC BY 4.0 OpenCSI intake. Research R, NOT firmware-exact representation A.

https://doi.org/10.5281/zenodo.19861032, Khamaisi, Sigg & Rodrigues (2026).
52/256 observed pairs differ across chips (publisher README says 246 for C6).
Arrival timestamps
are used because the source's board clock sync has large reported drift. Never
silently equate this with hardware parity. No precomputed calibration is used.
"""
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile

import numpy as np

from .data import ROOT, emulator, sha256

TRIALS = ("envA_S3", "envA_C6", "envB_S3prime", "envC_C3")
SPLITS = {"envA_S3": "train", "envA_C6": "train", "envB_S3prime": "validation", "envC_C3": "test"}
LABELS = {"empty_room": 0, "occupied_static": 1, "occupied_moving": 2}
ARCHIVE_MD5 = "5cde01eb260d1497ca6ee8b046fce1f3"


def unpack(root):
    root = Path(root)
    archive = root / "opencsi-dataset.tar.gz"
    digest = hashlib.md5()
    with archive.open("rb") as f:
        for b in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(b)
    if archive.stat().st_size != 723817579 or digest.hexdigest() != ARCHIVE_MD5:
        raise ValueError("OpenCSI archive differs from publisher checksum")
    allowed = {f"opencsi-dataset-release/trials/{trial}/{suffix}": (trial, suffix)
               for trial in TRIALS for suffix in ("trial.json", "annotations.jsonl", "raw/csi_raw.jsonl.zst")}
    found = set()
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            if member.name not in allowed:
                continue
            if not member.isfile() or not 0 < member.size < 512 * 1024 * 1024:
                raise ValueError("unexpected archive member")
            trial, suffix = allowed[member.name]
            target = root / trial / Path(suffix).name
            target.parent.mkdir(exist_ok=True)
            # All target paths come from this fixed allowlist, never tar names.
            with tar.extractfile(member) as source, target.open("wb") as out:
                shutil.copyfileobj(source, out)
            found.add(member.name)
    if found != set(allowed):
        raise ValueError("missing required trial members")
    return {"archive_md5": ARCHIVE_MD5, "archive_sha256": sha256(archive)}


def phases(root, trial):
    path = Path(root) / trial / "annotations.jsonl"
    intervals = sorted([json.loads(line) for line in path.read_text().splitlines()], key=lambda p: p["start_ts"])
    if (len(intervals) != 4 or intervals[0]["fine_label"] != "empty_room" or
            intervals[0]["end_ts"] - intervals[0]["start_ts"] < 130 or
            any(p["fine_label"] not in LABELS or p["end_ts"] <= p["start_ts"] for p in intervals) or
            any(b["start_ts"] < a["end_ts"] for a, b in zip(intervals, intervals[1:], strict=False))):
        raise ValueError("unknown or overlapping source truth protocol")
    return intervals


def load_links(root, trial, intervals):
    path = Path(root) / trial / "csi_raw.jsonl.zst"
    process = subprocess.Popen(["node", str(ROOT / "scripts/decompress-wifi-zstd.mjs"), str(path)],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
    links = defaultdict(lambda: {"csi": [], "time": [], "seq": set()})
    audit = Counter()
    try:
        for line in process.stdout:
            row = json.loads(line)
            tick = float(row["server_ts"])
            iq = np.asarray(row["iq_data"])
            if (not np.isfinite(tick) or iq.ndim != 2 or iq.shape[1] != 2 or
                    iq.shape[0] not in (52, 246, 256) or row["num_subcarriers"] != iq.shape[0] or not np.isfinite(iq).all() or
                    not np.equal(iq, np.rint(iq)).all() or np.max(np.abs(iq)) > 32767):
                raise ValueError("invalid source CSI shape or timestamp")
            if not intervals[0]["start_ts"] <= tick <= intervals[-1]["end_ts"]:
                audit["outside_truth_bounds"] += 1
                continue
            key = row["tx_mac"] + ">" + row["rx_mac"]
            link = links[key]
            if row["record_id"] in link["seq"]:
                audit["duplicate_sequences"] += 1
                continue
            link["seq"].add(row["record_id"])
            link["csi"].append(iq.astype(np.int16).reshape(-1))
            link["time"].append(tick)
            audit["packets"] += 1
    except Exception:
        process.kill()
        process.wait()
        raise
    process.stdout.close()
    error = process.stderr.read()
    if process.wait() != 0:
        raise ValueError("bundled Zstd decoder failed") from None
    del error  # do not echo arbitrary decoder/path diagnostics into a report
    return links, dict(audit)


def summarize(series):
    return np.concatenate([series.mean(0), series.std(0), *[np.quantile(series, q, axis=0) for q in (.1, .5, .9)]])


def link_windows(csi, clocks, intervals):
    reports = emulator.emulate(csi, (clocks - clocks[0]) * 1000)
    times = np.asarray([r["timeMs"] for r in reports], np.float64) / 1000 + clocks[0]
    amp = np.sqrt(np.asarray([r["amplitude"] for r in reports], np.float64))
    # Explicit publisher-annotated empty bootstrap, reserved from all scoring.
    reserved_until = intervals[0]["start_ts"] + 120
    quiet = (times >= intervals[0]["start_ts"] + 5) & (times < reserved_until)
    # The strict A intake found ZERO eligible dense windows: UDP arrival is
    # bursty and the firmware clock has backwards steps. R-sparse deliberately
    # uses observed amplitude summaries, no lag/FFT/interpolation. It is NOT a
    # workaround for the runtime parity gate, which remains false.
    if quiet.sum() < 100:
        return [], {"reason": "insufficient observed empty bootstrap", "reports": len(reports)}
    level = amp.mean(1)
    sigma = max(float(level[quiet].std()), .05)
    bin_sigma = np.maximum(amp[quiet].std(0), .05)
    z_level = (level - level[quiet].mean()) / sigma
    z_bins = np.abs((amp - amp[quiet].mean(0)) / bin_sigma).mean(1)
    # Three amplitude series. Missing jitter/slots are never replaced with zero.
    series = np.column_stack([np.abs(z_level), z_bins, amp.std(1) / np.maximum(level, .05)])
    windows = []
    fractions = []
    for start in np.arange(times[0] + 5, times[-1] - 10, 2.5):
        if start < reserved_until + 10:
            continue
        phase = next((p for p in intervals if p["start_ts"] + 10 <= start and start + 10 <= p["end_ts"] - 1), None)
        if phase is None:
            continue
        i = int(np.searchsorted(times, start))
        end = int(np.searchsorted(times, start + 10))
        clock = times[i:end]
        # Explicitly observed >=20% slots; no 3s+ hole; fresh edges. Coverage is
        # reported, not given to the classifier as a source/activity shortcut.
        if (len(clock) < 10 or clock[0] - start > 1.5 or start + 10 - clock[-1] > 1.5 or
                np.any(np.diff(clock) > 3) or not np.isfinite(series[i:end]).all()):
            continue
        x = summarize(series[i:end])
        changes = np.abs(np.diff(level[i:end])) / sigma
        dynamics = [float(level[i:end].std() / sigma), float(changes.mean()), float(np.quantile(changes, .9))]
        x = np.clip(np.r_[x, dynamics], -1000, 1000).astype(np.float32)
        windows.append((x, LABELS[phase["fine_label"]], float(start - phase["start_ts"]), float(start)))
        fractions.append(len(clock) / 50)
    return windows, {"reports": len(reports), "bootstrap_reports": int(quiet.sum()),
                     "sigma_level": sigma, "observed_windows": len(windows),
                     "observed_report_fraction_min_mean_max": [min(fractions), float(np.mean(fractions)), max(fractions)] if fractions else [],
                     "arrival_gap_ms_p50_p95_max": np.percentile(np.diff(clocks) * 1000, [50, 95, 100]).tolist()}


def prepare(root, trial, cache):
    cache = Path(cache)
    cache.mkdir(parents=True, exist_ok=True)
    root = Path(root)
    raw_hash = sha256(root / trial / "csi_raw.jsonl.zst")
    truth_hash = sha256(root / trial / "annotations.jsonl")
    fingerprint = sha256(Path(__file__)) + sha256(Path(emulator.__file__)) + raw_hash + truth_hash
    target = cache / (hashlib.sha256(fingerprint.encode()).hexdigest() + ".npz")
    if target.exists():
        with np.load(target, allow_pickle=False) as z:
            return {k: z[k] for k in z.files}
    intervals = phases(root, trial)
    links, audit = load_links(root, trial, intervals)
    xs, ys, ages, owners, starts, coverage = [], [], [], [], [], []
    for key, source in sorted(links.items()):
        clocks = np.asarray(source["time"])
        if len(clocks) < 2 or np.any(np.diff(clocks) <= 0) or len({len(v) for v in source["csi"]}) != 1:
            coverage.append({"link": key, "reason": "non-increasing arrival clock"})
            continue
        windows, measured = link_windows(np.asarray(source["csi"]), clocks, intervals)
        for x, y, age, start in windows:
            xs.append(x)
            ys.append(y)
            ages.append(age)
            owners.append(key)
            starts.append(start)
        coverage.append({"link": key, **measured})
    audit.update({"trial": trial, "partition": SPLITS[trial], "source_pairs": sorted({len(v["csi"][0]) // 2 for v in links.values()}),
                  "raw_sha256": raw_hash, "truth_sha256": truth_hash, "links": coverage,
                  "windows": len(ys), "runtime_parity": False, "representation": "R-sparse observed amplitude summaries, 18 features",
                  "empty_bootstrap_seconds": 120, "timestamp_source": "server arrival seconds"})
    result = {"x": np.asarray(xs, np.float32).reshape(-1, 18), "y": np.asarray(ys, int),
              "age": np.asarray(ages), "owner": np.asarray(owners), "start": np.asarray(starts),
              "audit": np.asarray(json.dumps(audit))}
    np.savez_compressed(target, **result)
    print(json.dumps({"trial": trial, "windows": len(ys), "links": len(links), "intake": audit["packets"]}), flush=True)
    return result
