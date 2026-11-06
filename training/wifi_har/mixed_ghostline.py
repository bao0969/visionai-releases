"""Independent router-to-ESP32-S3 replay of the labelled Ghostline pilot."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
import re
import struct
import tarfile

import numpy as np
import torch

from . import mixed_long, mixed_train as training
from .capture_filter import write_json
from .mixed_data import SLOTS_US, Corpus, dense_windows, raw_power, sha256

NAME = "solo-empty-boards-20261011-1552"
ARCHIVE_SHA = "2b8de493f0981bc8437beb042708dcd7edf9d2f70adabc6bc90e01e23b05215a"
CUES_SHA = "cdd319ea19576885e98364edfae74abb65058b7c88c37657803e80f21ba7c9e3"
MAGIC = 0xC5110001
RECORD = struct.Struct("<QH")
FRAME = struct.Struct("<IBBHIIbbH")
ZONE = timezone(timedelta(hours=3))


def read_cues(path):
    values = defaultdict(list)
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("Traceback"):
            break
        match = re.match(r"^(\d\d:\d\d:\d\d) (\w+) ", line)
        if match:
            wall = datetime.fromisoformat("2026-10-11T" + match[1]).replace(tzinfo=ZONE)
            values[match[2]].append(int(wall.timestamp()) * 1_000_000)
    result = []
    for start, stop, label in (("empty1_start", "empty1_end", 0), ("empty2_start", "empty2_end", 0),
                               ("stand_start", "stand_end", 1), ("free_start", "free_end", 2)):
        for a, b in zip(values[start], values[stop], strict=True):
            result.append((a, b, label))
    result.sort()
    if len(result) != 10 or any(b - a < 14_000_000 for a, b, _ in result):
        raise ValueError("publisher cue sequence is incomplete")
    if any(a[1] > b[0] for a, b in zip(result, result[1:], strict=False)):
        raise ValueError("publisher cue phases overlap")
    return result, values["recording_start"][0]


def parse_datagrams(stream):
    audit = Counter()
    lanes = defaultdict(list)
    first, prior = None, 0
    while header := stream.read(RECORD.size):
        if len(header) != RECORD.size:
            raise ValueError("truncated recording frame header")
        tick, size = RECORD.unpack(header)
        payload = stream.read(size)
        if len(payload) != size or size < 4 or tick < prior:
            raise ValueError("invalid datagram length or recording clock")
        first = tick if first is None else first
        prior = tick
        audit["all_datagrams"] += 1
        if struct.unpack_from("<I", payload)[0] != MAGIC:
            continue  # excludes v2 duplicates/peers, tracker and sync data
        if size < FRAME.size:
            raise ValueError("truncated ADR-018 header")
        _, receiver, antennas, carriers, frequency, seq, _, _, _ = FRAME.unpack_from(payload)
        if (not 1 <= receiver <= 6 or antennas != 1 or carriers != 192 or frequency != 2412
                or size != FRAME.size + 2 * carriers):
            raise ValueError("unexpected router frame representation")
        rows = lanes[receiver]
        if rows and seq <= rows[-1][1]:
            if seq == rows[-1][1]:
                audit["duplicate_sequence"] += 1
                continue
            raise ValueError("router link sequence went backwards")
        rows.append((tick, seq, payload[FRAME.size:]))
        audit["router_v1"] += 1
    return lanes, first, dict(audit)


def extract(root):
    path = root / f"{NAME}.tar.gz"
    cues = root / "cue-log.txt"
    if sha256(path) != ARCHIVE_SHA or sha256(cues) != CUES_SHA:
        raise ValueError("Ghostline archive or cues publisher SHA-256 mismatch")
    phases, recording_start = read_cues(cues)
    with tarfile.open(path, "r:gz") as archive:
        # Read only the documented raw CSI member. No archive extraction
        # and no tracker output as a label or feature.
        member = archive.getmember(f"{NAME}/raw.bin")
        if not member.isfile() or member.size != 69106840:
            raise ValueError("unexpected Ghostline raw archive member")
        with archive.extractfile(member) as stream:
            lanes, first, audit = parse_datagrams(stream)
    if (audit["all_datagrams"] != 211254 or set(lanes) != set(range(1, 7)) or
            not 0 <= first - recording_start < 2_000_000):
        raise ValueError("archive and cue alignment mismatch")
    corpus = Corpus()
    coverage = {}
    for receiver, rows in sorted(lanes.items()):
        ticks = np.asarray([a for a, _, _ in rows])
        if (np.diff(ticks) <= 0).any():
            raise ValueError("router lane clock did not increase")
        power = raw_power(np.frombuffer(b"".join(p for _, _, p in rows), dtype=np.int8).reshape(len(ticks), 384),
                          invalid_first=True)
        eligible, candidates = Counter(), Counter()
        for phase, (start, end, label) in enumerate(phases):
            lo, hi = start + 2_000_000, end - 2_000_000
            x, starts = dense_windows(ticks, power, begin=lo, end=hi)
            corpus.add("ghostline", "external", f"rx{receiver}/phase-{phase:02}", label, x, starts, ARCHIVE_SHA,
                       phase_start=start)
            candidates[label] += (hi - lo) // SLOTS_US
            eligible[label] += len(x)
        coverage[f"rx{receiver}"] = {"candidate": dict(candidates), "eligible": dict(eligible)}
    return corpus, {"archive_sha256": ARCHIVE_SHA, "cues_sha256": CUES_SHA,
                    "clock_offset_us": first - recording_start, "packets": audit,
                    "coverage_by_receiver": coverage, "physical_recordings": 1, "cue_phases": len(phases)}


def evaluate(root, run):
    output = run / "external-ghostline.json"
    if output.exists():
        raise ValueError("Ghostline pilot already evaluated")
    corpus, audit = extract(root)
    if not corpus.blocks:
        raise ValueError("no fully observed Ghostline windows")
    data = {k: np.concatenate([b[k] for b in corpus.blocks]) for k in corpus.blocks[0]}
    data["x"] = mixed_long.to_coarse(data["x"])
    train, _, _ = mixed_long.load_coarse(run)
    known = {row.tobytes() for row in train["x"]}
    if any(row.tobytes() in known for row in data["x"]):
        raise ValueError("Ghostline exact signal overlaps existing corpus")
    x, level = torch.from_numpy(data["x"]), torch.from_numpy(data["level"])
    ids = np.arange(len(x))
    results = {}
    preds = {"truth": data["y"], "phase_and_receiver": data["group"]}
    for name, view, model in mixed_long.models(run):
        p = training.predict(model, x if view == "level_control" else mixed_long.inputs(x, view), level, ids)
        preds[name.replace("/", "_")] = p
        results[name] = {
            "all_receiver_windows": training.classification_metrics(data["y"], p),
            "by_receiver": {rx: training.classification_metrics(data["y"][keep], p[keep])
                            for rx in audit["coverage_by_receiver"]
                            if (keep := np.char.startswith(data["group"], rx + "/")).any()},
        }
    np.savez_compressed(run / "predictions-ghostline.npz", **preds)
    write_json(output, {"evaluated_utc": training.now(), "selection_sha256": sha256(run / "selection.json"),
               "predictions_sha256": sha256(run / "predictions-ghostline.npz"), "code_sha256": sha256(Path(__file__)),
               "audit": audit, "runtime_parity": False, "models": results})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", type=Path, required=True)
    parser.add_argument("--run", type=Path)
    args = parser.parse_args()
    if args.run:
        torch.set_num_threads(2)
        evaluate(args.sources, args.run)
    else:
        _, audit = extract(args.sources)
        training.log(audit)


if __name__ == "__main__":
    main()
