"""One-time external replay of frozen mixed CSI models on Dubal et al. v1."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import csv
from datetime import datetime
import hashlib
import json
from pathlib import Path

import numpy as np
import torch

from .capture_filter import write_json
from .mixed_data import EMPTY, MOVING, STILL, Corpus, dense_windows, raw_power, sha256
from .mixed_train import Net, load_corpus, now, predict, score_sources

CSV_SHA256 = "304d0b31f2c027e7889ff130958484980ab9cb7002de4d949b33c03359ea6994"
EPOCH = datetime(2026, 10, 24)
LABELS = {"empty": EMPTY, "present": STILL, "moving": MOVING}


def read_source(path):
    if sha256(path) != CSV_SHA256:
        raise ValueError("publisher CSV checksum mismatch")
    lanes = defaultdict(list)
    clock_fields = Counter()
    with path.open(encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            wall = datetime.fromisoformat(row["pc_time"])
            delta = wall - EPOCH
            tick = (delta.days * 86400 + delta.seconds) * 1000000 + delta.microseconds
            iq = json.loads(row["csi_data"])
            if (not isinstance(iq, list) or len(iq) < 16 or len(iq) % 2 or
                    any(type(v) is not int or not -32768 <= v <= 32767 for v in iq)):
                raise ValueError("unexpected external I/Q format")
            clock_fields["rows_outside_int8"] += int(min(iq) < -128 or max(iq) > 127)
            # Receiver identities are used only to prevent mixing streams.
            key = (row["session_id"], row["receiver_id"])
            state = (row["interval_id"], row["label"], row["channel"], len(iq))
            lanes[key].append((tick, state, iq))
            clock_fields["device_zero" if row["local_timestamp"] == "0" else "device_nonzero"] += 1
    return lanes, clock_fields


def extract(path):
    lanes, clocks = read_source(path)
    audit = Counter()
    corpus = Corpus()
    for (session, _), rows in sorted(lanes.items()):
        ticks = np.asarray([t for t, _, _ in rows])
        if (np.diff(ticks) < 0).any():
            raise ValueError("external host clock went backwards within a receiver session")
        starts = [0]
        for i in range(1, len(rows)):
            if rows[i][1] != rows[i - 1][1] or ticks[i] - ticks[i - 1] > 400_000:
                starts.append(i)
        for first, end in zip(starts, starts[1:] + [len(rows)], strict=True):
            _, label, _, length = rows[first][1]
            audit["segments"] += 1
            if label not in LABELS or length != 384 or end - first < 50:
                audit["ineligible_segments"] += 1
                continue
            block = ticks[first:end]
            power = raw_power([r[2] for r in rows[first:end]])
            # Host clocks have only millisecond precision; identical arrivals
            # share one mean power at the actual timestamp.
            unique, inverse, counts = np.unique(block, return_inverse=True, return_counts=True)
            if len(unique) < 2:
                continue
            if len(unique) < len(block):
                merged = np.zeros((len(unique), power.shape[1]), np.float32)
                np.add.at(merged, inverse, power)
                power = merged / counts[:, None]
                audit["coincident_host_rows"] += len(block) - len(unique)
            power, start = dense_windows(unique, power)
            corpus.add("mendeley", "external", session, LABELS[label], power, start,
                       CSV_SHA256, phase_start=block[0])
            audit[f"windows_{label}"] += len(power)
    stats = {"lanes": len(lanes), "sessions": len({k[0] for k in lanes}),
             "input_rows": sum(map(len, lanes.values())), "clock_fields": dict(clocks),
             "segments": dict(audit), "file_sha256": CSV_SHA256}
    return corpus, stats


def external_replay(root, csv_path):
    target = root / "external-mendeley.json"
    if target.exists():
        raise ValueError("external source was already evaluated")
    selection_path = root / "selection.json"
    selected = json.loads(selection_path.read_text(encoding="utf-8"))
    data, _, _ = load_corpus(root)
    if selected["corpus_sha256"] != sha256(root / "corpus.npz"):
        raise ValueError("training corpus differs from frozen selection")
    corpus, audit = extract(csv_path)
    results = {}
    if corpus.blocks:
        test = {k: np.concatenate([b[k] for b in corpus.blocks]) for k in corpus.blocks[0]}
        dev = {hashlib.sha256(x.tobytes()).digest() for x in data["x"]}
        if any(hashlib.sha256(x.tobytes()).digest() in dev for x in test["x"]):
            raise ValueError("external window occurs in the existing corpus")
        x, level = torch.from_numpy(test["x"]), torch.from_numpy(test["level"])
        idx = np.arange(len(test["x"]))
        for row in selected["models"]:
            name = row["name"]
            checkpoint = root / f"{name}.pt"
            if row["checkpoint_sha256"] != sha256(checkpoint):
                raise ValueError("classifier checkpoint checksum mismatch")
            model = Net(row["variant"])
            model.load_state_dict(torch.load(checkpoint, weights_only=True))
            results[name] = score_sources(test, idx, predict(model, x, level, idx))["mendeley"]
    report = {"evaluated_utc": now(), "selection_sha256": sha256(selection_path),
              "evaluation_code_sha256": sha256(Path(__file__)), "selected": selected["selected"],
              "source": "Dubal et al. CC BY 4.0, doi:10.17632/zycty7ksky.1",
              "present_semantics": "relatively stationary per publisher README; not long stillness",
              "clock": "recorded PC arrivals; publisher device tick is a placeholder where zero",
              "runtime_parity": False, "intake": audit, "models": results}
    write_json(target, report)
    print(json.dumps({"intake": audit, "selected": results.get(selected["selected"])}, allow_nan=False))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--run", required=True, type=Path)
    p.add_argument("--csv", required=True, type=Path)
    args = p.parse_args()
    torch.set_num_threads(2)
    external_replay(args.run, args.csv)


if __name__ == "__main__":
    main()
