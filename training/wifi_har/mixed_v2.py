"""OfficeHAR + prior corpus, with a per-band temporal invariance ablation."""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path

import numpy as np
import torch

from . import home_data, mixed_train as training
from .capture_filter import write_json
from .mixed_data import EMPTY, OCCUPIED, Corpus, dense_windows, raw_power, sha256
from .mixed_external import extract

OFFICE_REVISION = "09ba0b924224b9fb457547d248f872907eaf95cf"
OFFICE_HASHES = {
    "empty_1.csv": "4e64c899900dde48395d5fafa690bc0420d9741743fab07fa4a32f5cd3210174",
    "watch_1.csv": "229ac864e01eafde04ccab00f5ada4c53feed6344d0373ff103581413eaa4482",
    "eat_1.csv": "c97f8eddd6f8a5d159c5ee771164486e1f92be41ff6facb84647ea532e4dbb29",
    "work.csv": "a5b5512b38842c521a2cf141115a297667a693918ccc316b4addf50debcc7c34",
}
OLD_SELECTION = "803b4b6039daf8cd5cf801d74658834a2a97323a45e5351ab996d86d80d99921"
VIEWS = ("shape", "temporal")
MODES = ("scratch", "mixed_ssl")


def view_input(x, view):
    if view == "shape":
        return x
    if view == "temporal":
        # Multiplicative band gain is an additive log offset. Remove it
        # without looking at any of the subsequently masked reports.
        return x - x[:, :5].median(dim=1, keepdim=True).values
    raise ValueError("unknown representation")


def guarded_office_windows(ticks, power):
    begin, end = int(ticks[0]), int(ticks[-1])
    cut = begin + (end - begin) * 4 // 5
    return (
        dense_windows(ticks, power, begin=begin + 5_000_000, end=cut - 15_000_000),
        dense_windows(ticks, power, begin=cut + 15_000_000, end=end),
    )


def add_office(corpus, office):
    audit = []
    for name, digest in OFFICE_HASHES.items():
        path = office / name
        if sha256(path) != digest:
            raise ValueError("OfficeHAR publisher checksum mismatch")
        raw, ticks, _, rejected = home_data.read_csv(path, skip_malformed=True)
        power = raw_power(raw)
        label = EMPTY if name.startswith("empty") else OCCUPIED
        # Watch is seated, low-motion occupation. No OfficeHAR label
        # guarantees walking or uninterrupted motionlessness.
        for split, (window, starts) in zip(("train", "office_tail"), guarded_office_windows(ticks, power), strict=True):
            corpus.add("office_har", split, name, label, window, starts, digest, phase_start=ticks[0])
        audit.append({"recording": name, "packets": len(raw), "duration_s": float((ticks[-1] - ticks[0]) / 1e6),
                      "dropped": rejected})
    return audit


def protect_splits(data):
    seen = {}
    for row, split in zip(data["x"], data["split"], strict=True):
        key = hashlib.sha256(row.tobytes()).digest()
        prior = seen.setdefault(key, split)
        if prior != split:
            raise ValueError("identical CSI windows cross V2 partitions")


def build(v1, run, office, dubal_csv):
    if sha256(v1 / "selection.json") != OLD_SELECTION:
        raise ValueError("original training receipt mismatch")
    data, _, _ = training.load_corpus(v1)
    corpus = Corpus()
    office_audit = add_office(corpus, office)
    dubal, dubal_audit = extract(dubal_csv)
    # Previously exposed in V1: the entire source can help development,
    # but cannot be a V2 selection set or a V2 test set.
    for block in dubal.blocks:
        block["split"] = np.repeat("train", len(block["x"]))
    blocks = [data, *corpus.blocks, *dubal.blocks]
    merged = {key: np.concatenate([b[key] for b in blocks]) for key in data}
    protect_splits(merged)
    run.mkdir(parents=True, exist_ok=False)
    np.savez_compressed(run / "corpus.npz", **merged)
    counts = Counter(f"{s}/{p}/{int(y)}" for s, p, y in zip(merged["source"], merged["split"], merged["y"], strict=True))
    write_json(run / "intake.json", {"corpus_sha256": sha256(run / "corpus.npz"),
               "v1_selection_sha256": OLD_SELECTION, "v1_corpus_sha256": sha256(v1 / "corpus.npz"),
               "office_revision": OFFICE_REVISION, "office_hashes": OFFICE_HASHES, "office_audit": office_audit,
               "dubal": dubal_audit, "office_inventory": corpus.inventory, "counts": dict(sorted(counts.items()))})
    training.log({"corpus": dict(sorted(counts.items()))})


def code_fingerprints():
    return {Path(p).name: sha256(Path(p)) for p in (__file__, training.__file__)}


def fit(run):
    if (run / "selection.json").exists():
        raise ValueError("V2 is already frozen")
    data, x, level = training.load_corpus(run)
    train, val, site = (np.flatnonzero(data["split"] == k) for k in ("train", "validation", "site_train"))
    if not {"office_har", "mendeley"} <= set(data["source"][train]) or not len(site):
        raise ValueError("V2 requires new public source windows and native pretraining data")
    results = []
    for view in VIEWS:
        target = run / view
        target.mkdir(exist_ok=True)
        inputs = view_input(x, view)
        for variant in (*MODES, *(("gain_control",) if view == "shape" else ())):
            for seed in (training.SEEDS[:1] if variant == "gain_control" else training.SEEDS):
                row = training.fit(data, inputs, level, train, val, site, variant, seed, target)
                row["view"] = view
                row["method"] = f"{view}/{variant}"
                results.append(row)
    means = {k: float(np.mean([r["validation_score"] for r in results if r["method"] == k]))
             for k in sorted({r["method"] for r in results})}
    method = max((m for m in means if "gain_control" not in m), key=means.get)
    selected = max((r for r in results if r["method"] == method), key=lambda r: r["validation_score"])
    write_json(run / "selection.json", {"selected": f"{selected['view']}/{selected['name']}",
               "corpus_sha256": sha256(run / "corpus.npz"), "frozen_utc": training.now(),
               "code": code_fingerprints(), "method_means": means, "models": results,
               "selection": "old public development groups only; highest mean across fixed seeds, then best seed",
               "train_windows": len(train), "validation_windows": len(val), "site_pretraining_windows": len(site)})
    training.log({"selected": f"{selected['view']}/{selected['name']}", "means": means})


def frozen_models(run):
    selection = json.loads((run / "selection.json").read_text(encoding="utf-8"))
    if selection["code"] != code_fingerprints() or selection["corpus_sha256"] != sha256(run / "corpus.npz"):
        raise ValueError("V2 checkpoint inputs changed")
    for row in selection["models"]:
        path = run / row["view"] / f"{row['name']}.pt"
        if sha256(path) != row["checkpoint_sha256"]:
            raise ValueError("V2 checkpoint checksum mismatch")
        model = training.Net(row["variant"])
        model.load_state_dict(torch.load(path, weights_only=True))
        yield f"{row['view']}/{row['name']}", row, model


def office_tail_results(data, idx, probs):
    results = training.score_sources(data, idx, probs)["office_har"]
    rows = data["group"][idx]
    results["by_recording"] = {
        str(name): {"windows": int((rows == name).sum()),
                    "occupied_calls": int((probs[rows == name, 1:].sum(1) >= .5).sum())}
        for name in np.unique(rows)}
    return results


def evaluate(run):
    output = run / "evaluation.json"
    if output.exists():
        raise ValueError("V2 was already evaluated")
    data, x, level = training.load_corpus(run)
    tail, regression, site = (np.flatnonzero(data["split"] == k)
                              for k in ("office_tail", "regression", "site_holdout"))
    if not len(tail):
        raise ValueError("OfficeHAR temporal tail is missing")
    results = {}
    predictions = {"tail_truth": data["y"][tail], "tail_recording": data["group"][tail],
                   "regression_truth": data["y"][regression]}
    for name, row, model in frozen_models(run):
        inputs = view_input(x, row["view"])
        pt, pr, ps = (training.predict(model, inputs, level, i) for i in (tail, regression, site))
        for key, p in (("office_tail", pt), ("regression", pr), ("unlabelled_native", ps)):
            predictions[f"{name.replace('/', '_')}_{key}"] = p
        results[name] = {"office_tail": office_tail_results(data, tail, pt),
                         "regression": training.score_sources(data, regression, pr),
                         "unlabelled_native": {"windows": len(ps), "accuracy_measured": False}}
    np.savez_compressed(run / "predictions.npz", **predictions)
    write_json(output, {"evaluated_utc": training.now(), "selection_sha256": sha256(run / "selection.json"),
               "predictions_sha256": sha256(run / "predictions.npz"), "models": results,
               "runtime_parity": False, "promoted": False,
               "office_tail_scope": "different time blocks from the same four public recordings",
               "native_activity_truth": None})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("build", "fit", "evaluate"))
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--v1", type=Path)
    parser.add_argument("--office", type=Path)
    parser.add_argument("--dubal", type=Path)
    args = parser.parse_args()
    if args.action == "build":
        if not (args.v1 and args.office and args.dubal):
            parser.error("build requires --v1, --office and --dubal")
        build(args.v1, args.run, args.office, args.dubal)
        return
    torch.set_num_threads(2)
    torch.use_deterministic_algorithms(True)
    lock = args.run / "training.lock"
    with lock.open("x") as stream:
        stream.write(str(os.getpid()))
    try:
        (fit if args.action == "fit" else evaluate)(args.run)
    finally:
        lock.unlink()


if __name__ == "__main__":
    main()
