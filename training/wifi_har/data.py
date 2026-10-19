"""Read-only catalogue loading and matched, session-local representations."""
from __future__ import annotations

import hashlib
import importlib.util
import json
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
LABELS = ("empty", "static_presence", "motion")
spec = importlib.util.spec_from_file_location("csi_emulator", ROOT / "scripts/emulate-csi-reports.py")
emulator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(emulator)


def sha256(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


@dataclass(frozen=True)
class Recording:
    id: str
    dataset: str
    session: str
    group: str
    environment: str
    receiver: str
    label: int
    label4: int
    path: Path
    reports: Path
    role: str
    chip: str

    @property
    def board_room(self):
        return f"{self.dataset}|{self.receiver}|{self.environment}"


def inventory(root):
    root = Path(root)
    records, excluded, catalogues = [], [], {}
    for dataset, catalogue in (("buet", root / "buet_info.json"),
                               ("espectre", root / "espectre/data/dataset_info.json")):
        catalogues[str(catalogue)] = sha256(catalogue)
        for label, entries in json.loads(catalogue.read_text(encoding="utf-8"))["files"].items():
            for entry in entries:
                if entry.get("exclude") or entry.get("dataset_role") == "exclude":
                    excluded.append({"dataset": dataset, **entry})
                    continue
                filename = entry["filename"]
                session = entry.get("session", filename.removesuffix(".npz"))
                group = (session.split("_")[0] if not session.startswith("empty_") else
                         f"empty-fold-{(int(session.split('_')[1]) - 1) % 3 + 1}") if dataset == "buet" else entry["environment"]
                label4 = 0 if label == "empty" else 3 if label == "motion" else 1 if "sit_" in session else 2
                path = root / "buet-npz" / filename if dataset == "buet" else root / "espectre/data" / label / filename
                report = root / f"{dataset}-reports" / filename.replace(".npz", ".log")
                if not path.is_file():
                    raise FileNotFoundError(path)
                records.append(Recording(f"{dataset}/{filename}", dataset, f"{dataset}/{session}", group,
                                         entry["environment"], entry["device_id"], LABELS.index(label),
                                         label4, path, report, entry.get("dataset_role", ""), entry.get("chip", "")))
    counts = Counter((r.dataset, LABELS[r.label], r.group, r.environment, r.receiver) for r in records)
    rows = [dict(zip(("dataset", "label", "group", "environment", "receiver"), key, strict=True), recordings=n)
            for key, n in sorted(counts.items())]
    return records, {"counts": rows, "excluded": excluded, "catalogue_hashes": catalogues}


def read_reports(recording):
    if recording.reports.exists():
        return [json.loads(line) for line in recording.reports.read_text().splitlines() if line.strip()]
    with np.load(recording.path, allow_pickle=False) as raw:
        return emulator.emulate(raw["csi_data"], raw["device_ticks_us"].astype(np.float64) / 1000)


def normalize_window(x, amplitude_channels):
    """One scalar mean/std of THIS window's amplitude; preserve spectral shape.

    No per-recording fit, channel fit, validation fit, or test fit exists.
    Jitter and the slow-jitter availability mask are unchanged.
    """
    x = np.array(x, dtype=np.float32, copy=True)
    amplitude = x[:, :amplitude_channels]
    x[:, :amplitude_channels] = (amplitude - amplitude.mean()) / max(float(amplitude.std()), 0.05)
    return x


def make_windows(reports, csi, ticks_us):
    """Shared 10 s windows on 2.5 s grid, after the engine's 5 s warmup.

    A uses 50 consecutive reports (alternating 12/13 report strides). B uses
    200 clock-interpolated 20 Hz samples. Reject gaps instead of bridging them.
    Full CSI amplitude is sqrt(I²+Q²), whereas A retains firmware power bins.
    """
    times = np.asarray([r["timeMs"] for r in reports], dtype=np.float64)
    a = np.asarray([[*np.log1p(r["amplitude"]), r.get("jitter", 0), r.get("jitterSlow", 0),
                     float("jitterSlow" in r)] for r in reports], dtype=np.float32)
    clock = np.asarray(ticks_us, dtype=np.float64) / 1000
    order = np.argsort(clock, kind="stable")
    clock = clock[order] - clock[order][0]
    amplitude = np.sqrt(emulator.frame_powers(csi[order]).astype(np.float32))
    bands = np.stack([v.mean(axis=1) for v in np.array_split(amplitude, 32, axis=1)], axis=1)
    unique = np.r_[True, np.diff(clock) > 0]
    clock, bands = clock[unique], bands[unique]
    starts, aa, bb = [], [], []
    if len(clock) < 2 or len(reports) < 50:
        return np.empty((0, 50, 11), np.float32), np.empty((0, 200, 32), np.float32), np.array([])
    for start in np.arange(5000, min(times[-1], clock[-1]) - 10000 + 1, 2500):
        index = int(np.searchsorted(times, start))
        rt = times[index:index + 50]
        if len(rt) != 50 or rt[-1] >= start + 10000 or np.any(np.diff(rt) > 400):
            continue
        lo, hi = max(0, np.searchsorted(clock, start) - 1), np.searchsorted(clock, start + 10000) + 1
        if np.any(np.diff(clock[lo:hi]) > 250):
            continue
        grid = start + np.arange(200) * 50
        full = np.stack([np.interp(grid, clock, bands[:, j]) for j in range(32)], axis=1)
        starts.append(float(start))
        aa.append(normalize_window(a[index:index + 50], 8))
        bb.append(normalize_window(np.log1p(full), 32))
    return (np.asarray(aa, dtype=np.float32).reshape(-1, 50, 11),
            np.asarray(bb, dtype=np.float32).reshape(-1, 200, 32), np.asarray(starts))


def load_windows(records, cache_dir):
    """Cache derived arrays only in the explicitly gitignored runs directory."""
    cache_dir = Path(cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    arrays = {"A": [], "B": []}
    implementation = sha256(Path(__file__)) + sha256(ROOT / "scripts/emulate-csi-reports.py")
    owners, starts, hashes, coverage = [], [], {}, []
    for ri, rec in enumerate(records):
        digest = sha256(rec.path)
        rh = sha256(rec.reports) if rec.reports.exists() else "emulate-default-22ms"
        hashes[rec.id] = {"raw_sha256": digest, "reports_sha256": rh}
        key = hashlib.sha256(f"{implementation}:{digest}:{rh}".encode()).hexdigest()
        cache = cache_dir / f"{key}.npz"
        if cache.exists():
            with np.load(cache, allow_pickle=False) as z:
                a, b, ts = z["A"], z["B"], z["starts"]
        else:
            reports = read_reports(rec)
            with np.load(rec.path, allow_pickle=False) as raw:
                a, b, ts = make_windows(reports, raw["csi_data"], raw["device_ticks_us"])
            np.savez(cache, A=a, B=b, starts=ts)
        arrays["A"].append(a)
        arrays["B"].append(b)
        owners.extend([ri] * len(ts))
        starts.extend(ts.tolist())
        coverage.append({"recording": rec.id, "windows": len(ts)})
    return {k: np.concatenate(v) for k, v in arrays.items()}, np.asarray(owners), np.asarray(starts), hashes, coverage


def window_hashes(x):
    return [hashlib.sha256(np.ascontiguousarray(w, dtype=np.float32).tobytes()).hexdigest() for w in x]


def duplicate_audit(hashes, partitions):
    seen, duplicates = {}, []
    for split, indices in partitions.items():
        for i in indices:
            h = hashes[i]
            if h in seen and seen[h][0] != split:
                duplicates.append({"sha256": h, "first_split": seen[h][0], "second_split": split,
                                   "first_index": int(seen[h][1]), "second_index": int(i)})
            else:
                seen[h] = (split, i)
    return duplicates


def training_reference(records, train_ids, board_room, loader):
    """Optional variant primitive: loader can only receive training empty ids.

    The fixed benchmark does not use reference-relative features: cross-room
    training cannot supply a matching reference. This function never falls back
    to test/calibration data and returns None when a reference is unavailable.
    """
    candidates = [r for r in records if r.id in train_ids and r.label == 0 and r.board_room == board_room]
    return loader(sorted(candidates, key=lambda r: r.id)[0]) if candidates else None
