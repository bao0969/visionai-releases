"""Dense amplitude input for offline cross-source Wi-Fi CSI research."""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import tempfile

import numpy as np

from . import capture_filter, home_data

FRAMES = 50
BINS = 8
TICK_US = 200_000
SLOTS_US = FRAMES * TICK_US
EMPTY, STILL, MOVING, OCCUPIED = range(4)


def sha256(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def raw_power(iq, *, invalid_first=False):
    """Eight equal-width bins on the source's observed frequency span."""
    iq = np.asarray(iq)
    if iq.ndim != 2 or iq.shape[1] % 2 or iq.shape[1] < 16:
        raise ValueError("invalid interleaved I/Q shape")
    pairs = iq.astype(np.float32).reshape(len(iq), -1, 2)
    power = np.square(pairs).sum(axis=2)
    if invalid_first:
        power = power[:, 2:]
    return bin_power(power)


def bin_power(power):
    if power.ndim != 2 or power.shape[1] < BINS or not np.isfinite(power).all() or (power < 0).any():
        raise ValueError("invalid subcarrier power")
    return np.column_stack([band.mean(axis=1) for band in np.array_split(power, BINS, axis=1)])


def dense_windows(ticks, power, *, begin=None, end=None):
    """Use only observed slots; no synthetic cadence or cross-label windows."""
    ticks = np.asarray(ticks, dtype=np.int64)
    if (ticks.ndim != 1 or power.shape != (len(ticks), BINS) or
            len(ticks) < 2 or (np.diff(ticks) <= 0).any()):
        raise ValueError("invalid observed source clock or power shape")
    begin = int(ticks[0]) + 5_000_000 if begin is None else int(begin)
    end = int(ticks[-1]) if end is None else int(end)
    n = (end - begin) // SLOTS_US * FRAMES
    if n <= 0:
        return np.empty((0, FRAMES, BINS), np.float32), np.empty(0, np.int64)
    if n > 360_000:
        raise ValueError("unreasonable capture span")
    slot = (ticks - begin) // TICK_US
    keep = (slot >= 0) & (slot < n) & np.isfinite(power).all(axis=1) & (power.sum(axis=1) > 0)
    counts = np.bincount(slot[keep], minlength=n)
    total = np.zeros((n, BINS), np.float64)
    np.add.at(total, slot[keep], power[keep])
    observed = (counts.reshape(-1, FRAMES) > 0).all(axis=1)
    total /= np.maximum(counts[:, None], 1)
    return total.reshape(-1, FRAMES, BINS)[observed].astype(np.float32), (
        begin + np.flatnonzero(observed) * SLOTS_US)


def features(power):
    """Suppress scalar gain; retain relative spectrum and temporal dynamics."""
    logs = np.log(np.maximum(np.asarray(power, np.float32), .25))
    # The first second is visible in both pretraining and classification.
    # No normalization uses a masked target report.
    baseline = np.median(logs[:, :5].mean(axis=-1), axis=1)
    return np.clip(logs - baseline[:, None, None], -8, 8)


class Corpus:
    def __init__(self):
        self.blocks = []
        self.inventory = []

    def add(self, source, split, group, label, power, starts, digest, *, phase_start=None):
        if power.shape != (len(starts), FRAMES, BINS):
            raise ValueError("inconsistent power window shape")
        self.inventory.append({"source": source, "split": split, "group": group,
                               "label": label, "sha256": digest, "windows": len(power)})
        if not len(power):
            return
        rows = len(power)
        x = features(power)
        self.blocks.append(dict(x=x, level=np.log(np.maximum(power, .25)).mean((1, 2)),
                                source=np.repeat(source, rows), split=np.repeat(split, rows),
                                group=np.repeat(group, rows), y=np.full(rows, label, np.int8),
                                age=(starts - phase_start) / 1e6 if phase_start is not None
                                else np.full(rows, -1.0)))

    def save(self, output):
        keys = self.blocks[0]
        arrays = {key: np.concatenate([b[key] for b in self.blocks]) for key in keys}
        # Any exact cross-partition duplicate involving fitting is leakage,
        # even if two source filenames or labels differ.
        seen = {}
        for row, split in zip(arrays["x"], arrays["split"], strict=True):
            digest = hashlib.sha256(row.tobytes()).digest()
            past = seen.setdefault(digest, split)
            if past != split and ({past, split} & {"train", "site_train", "validation"}):
                raise ValueError("identical CSI windows cross development partitions")
        np.savez_compressed(output, **arrays)


def add_home(corpus, root):
    for name, digest in sorted(home_data.HASHES.items()):
        path = root / name
        if sha256(path) != digest:
            raise ValueError("HomeOccupancy hash mismatch")
        raw, ticks, _, _ = home_data.read_csv(path, skip_malformed=True)
        power, starts = dense_windows(ticks, raw_power(raw))
        split = {"train": "train", "validation": "validation", "test": "regression"}[home_data.partition(name)]
        # Neither sleep nor desk work asserts walking or seated stillness.
        label = EMPTY if name.startswith("empty") else OCCUPIED
        corpus.add("home", split, name, label, power, starts, digest, phase_start=ticks[0])


def add_espectre(corpus, root):
    info = json.loads((root / "dataset_info.json").read_text(encoding="utf-8"))
    rejected = Counter()
    for state, label in (("empty", EMPTY), ("static_presence", STILL), ("motion", MOVING)):
        for row in info["files"][state]:
            role, room = row["dataset_role"], row["environment"]
            text = row.get("description", "").lower()
            if any(word in text for word in ("prefix", "rebuilt", "tail")):
                rejected["derived_prefix_or_tail"] += 1
                continue
            if role == "train" and room in {"bedroom", "living_room"}:
                split = "train"
            elif role == "selection" and room == "hobby_room":
                split = "validation"
            elif role == "holdout":
                split = "regression"
            else:
                rejected["role_room_not_selected"] += 1
                continue
            name = row["filename"]
            if not re.fullmatch(r"[A-Za-z0-9_.-]+\.npz", name) or row["subcarriers"] != 64:
                rejected["unsupported_format"] += 1
                continue
            path = root / state / name
            with np.load(path, allow_pickle=False) as z:
                if str(z["label"]) != state:
                    raise ValueError("catalog/recording label mismatch")
                iq = z["csi_data"]
                ticks = z["device_ticks_us"].astype(np.int64)
                if {"ltf_type", "channel_width"} <= set(z.files):
                    if not (len(np.unique(z["ltf_type"])) == len(np.unique(z["channel_width"])) == 1):
                        rejected["mixed_phy"] += 1
                        continue
            if (np.diff(ticks) <= 0).any():
                rejected["nonmonotonic_clock"] += 1
                continue
            power, starts = dense_windows(ticks, raw_power(iq))
            corpus.add("espectre", split, f"{room}/{name}", label, power, starts,
                       sha256(path), phase_start=ticks[0])
    return {"catalog_sha256": sha256(root / "dataset_info.json"), "excluded": dict(rejected)}


def add_site(corpus, root):
    by_boot = {}

    def collect(meta, packets):
        if not meta["session"].startswith("0.6.4/"):
            return
        group = meta["session"]
        by_boot.setdefault(group, []).append(
            (np.asarray([p["amplitude"] for p in packets], np.float32),
             meta["first_host_ms"] * 1000, meta["id"]))

    with tempfile.TemporaryDirectory(prefix="visionai-mixed-filter-") as temp:
        output = Path(temp)
        capture_filter.run(root, output, on_window=collect)
        summary = json.loads((output / "summary.json").read_text(encoding="utf-8"))
    ordered = sorted(by_boot, key=lambda group: by_boot[group][0][1])
    if len(ordered) < 2:
        raise ValueError("need distinct native boots to reserve a site holdout")
    for group in ordered:
        split = "site_holdout" if group == ordered[0] else "site_train"
        power, starts, ids = zip(*by_boot[group], strict=True)
        digest = hashlib.sha256("".join(ids).encode()).hexdigest()
        corpus.add("site", split, group, -1, np.stack(power), np.asarray(starts), digest)
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    corpus = Corpus()
    add_home(corpus, args.root / "home-occupancy")
    espectre = add_espectre(corpus, args.root / "espectre" / "data")
    site = add_site(corpus, args.root / "site-continuous-20261105")
    corpus.save(args.output / "corpus.npz")
    audit = {"espectre": espectre, "site": site,
             "source_code_sha256": sha256(Path(__file__)),
             "corpus_sha256": sha256(args.output / "corpus.npz"), "inventory": corpus.inventory}
    capture_filter.write_json(args.output / "intake.json", audit)
    print(json.dumps(dict(Counter({
        f"{source}/{split}": sum(r["windows"] for r in corpus.inventory if r["source"] == source and r["split"] == split)
        for source, split in {(r["source"], r["split"]) for r in corpus.inventory}})), sort_keys=True))


if __name__ == "__main__":
    main()
