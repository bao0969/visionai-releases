"""Offline CSI training with annotated multi-minute stationary segments."""
from __future__ import annotations

import argparse
from collections import Counter
import csv
from datetime import datetime, timezone
import gzip
import hashlib
import json
import os
from pathlib import Path
import re

import numpy as np
import torch

from . import mixed_train as training, mixed_v2 as v2
from .capture_filter import write_json
from .mixed_data import BINS, FRAMES, SLOTS_US, Corpus, bin_power, sha256
from .mixed_ehunam import MEMBER as EHUNAM_MEMBER, input_windows

SCHEURER_FILES = {"annotations.csv": (39601, "b759dfa24cc9394c92572a6c1b6620fb"),
                  "260-4.csi.json.gz": (476909355, "8cf066a95099b5c6cfeb7ddaf05ee8ee")}
V2_SELECTION = "7adf4d2e801343a4bd35b959ef669bd0492079bd7aa669dde46ee82af943a4d7"
EHUNAM_EVALUATION = "864a978265ab2b91ea2d28f04c887d6750a09bb69b657f39cb581edd0db79dab"
DAYS = {"2018-07-23": "train", "2018-07-26": "validation", "2018-07-30": "long_holdout"}
LABELS = {"Gone": 0, "Stationary": 1, "Mobile": 2}
VIEW_NAMES = ("temporal", "differential")
TIMESTAMP = re.compile(rb'^\{\s*"t"\s*:\s*(\d+\.\d{6})\s*,')
COARSE_FRAMES = 10
COARSE_US = 1_000_000


def to_coarse(x):
    """Reduce the existing complete five-Hz windows to measured one-second means."""
    blocks = x.reshape(len(x), COARSE_FRAMES, FRAMES // COARSE_FRAMES, BINS)
    return np.log(np.exp(blocks).mean(axis=2))


def append_coarse(corpus, split, group, label, power, starts, digest, phase_start):
    n = len(power)
    corpus.inventory.append({"source": "scheurer260", "split": split, "group": group,
                             "label": label, "sha256": digest, "windows": n})
    if not n:
        return
    logs = np.log(np.maximum(power, .25))
    base = logs[:, :2].mean(axis=(1, 2))
    corpus.blocks.append({"x": np.clip(logs - base[:, None, None], -8, 8),
                          "level": logs.mean((1, 2)), "source": np.repeat("scheurer260", n),
                          "split": np.repeat(split, n), "group": np.repeat(group, n),
                          "y": np.full(n, label, np.int8), "age": (starts - phase_start) / 1e6})


def publisher_digest(root, name):
    path = root / name
    size, md5 = SCHEURER_FILES[name]
    if path.stat().st_size != size:
        raise ValueError(f"{name} does not match publisher byte count")
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "md5").hexdigest() != md5:
            raise ValueError(f"{name} publisher checksum mismatch")
    return sha256(path)


def micros(timestamp):
    a, b = timestamp.split(".", maxsplit=1)
    if len(b) > 6:
        raise ValueError("clock precision differs from publisher dictionary")
    return int(a) * 1_000_000 + int(b.ljust(6, "0"))


def phases(path):
    result = []
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            if row["room"] != "260":
                continue
            start, end = (micros(row[key]) for key in ("begin_time", "end_time"))
            day = datetime.fromtimestamp(start / 1e6, timezone.utc).date().isoformat()
            if day not in DAYS or row["oid"] != "O2" or end <= start:
                raise ValueError("unexpected room, participant, annotation or session")
            state = row["label"]
            if state in LABELS:
                result.append((start, end, day, LABELS[state]))
    result.sort()
    if set(DAYS) != {d for _, _, d, _ in result} or any(a[1] > b[0] for a, b in zip(result, result[1:], strict=False)):
        raise ValueError("overlapping or missing annotated sessions")
    return result


def add_scheurer(corpus, root):
    digests = {name: publisher_digest(root, name) for name in SCHEURER_FILES}
    marked = phases(root / "annotations.csv")
    guarded = [(a + 2_000_000, b - 2_000_000) for a, b, _, _ in marked]
    slots = [max(0, (b - a) // SLOTS_US) * COARSE_FRAMES for a, b in guarded]
    totals = [np.zeros((n, 30), dtype=np.float64) for n in slots]
    counts = [np.zeros(n, dtype=np.int64) for n in slots]
    audit = Counter()
    i, prior = 0, None
    with gzip.open(root / "260-4.csi.json.gz", "rb") as stream:
        for line in stream:
            match = TIMESTAMP.match(line)
            if not match:
                raise ValueError("unexpected published row format")
            tick = micros(match[1].decode("ascii"))
            audit["source_rows"] += 1
            if prior is not None and tick < prior:
                raise ValueError("source clock went backwards")
            prior = tick
            while i < len(marked) and tick >= guarded[i][1]:
                i += 1
            if i == len(marked):
                continue  # read through the end to check the gzip trailer
            slot = (tick - guarded[i][0]) // COARSE_US
            if not 0 <= slot < slots[i]:
                continue
            csi = json.loads(line)["csi"]
            if len(csi) != 30 or any(len(pair) != 3 for pair in csi):
                raise ValueError("unexpected number of subcarriers or antenna pairs")
            # Use the first published antenna pair throughout. Do not select
            # a link using labels, metrics, RSSI or signal strength.
            pair = [(p[0]["r"], p[0]["i"]) for p in csi]
            if any(type(x) is not int or not -32768 <= x <= 32767 for p in pair for x in p):
                raise ValueError("unexpected I/Q sample")
            power = np.fromiter((r * r + j * j for r, j in pair), dtype=np.float64, count=30)
            if power.any():
                totals[i][slot] += power
                counts[i][slot] += 1
                audit["eligible_raw_rows"] += 1
    coverage = Counter()
    for idx, (a, b, day, label) in enumerate(marked):
        observed = (counts[idx].reshape(-1, COARSE_FRAMES) > 0).all(axis=1)
        means = totals[idx] / np.maximum(counts[idx][:, None], 1)
        windows = bin_power(means).reshape(-1, COARSE_FRAMES, BINS)[observed].astype(np.float32)
        starts = guarded[idx][0] + np.flatnonzero(observed) * SLOTS_US
        append_coarse(corpus, DAYS[day], f"{day}/phase-{idx:02}", label, windows, starts,
                      digests["260-4.csi.json.gz"], phase_start=a)
        coverage[day, label, "candidate"] += len(observed)
        coverage[day, label, "observed"] += len(windows)
        if b - a > 130_000_000 and label == 1:
            coverage[day, label, "after130"] += int((starts >= a + 130_000_000).sum())
    return {"sha256": digests, "counts": dict(audit),
            "coverage": {f"{day}/{label}/{k}": value for (day, label, k), value in sorted(coverage.items())}}


def add_exposed_ehunam(corpus, root, previous):
    receipt = previous / "external-ehunam.json"
    if sha256(receipt) != EHUNAM_EVALUATION:
        raise ValueError("original EHUNAM receipt differs from V2")
    data = json.loads(receipt.read_text(encoding="utf-8"))
    for item in data["inventory"]:
        name = item["group"]
        if not EHUNAM_MEMBER.fullmatch(name) or sha256(root / name) != item["sha256"]:
            raise ValueError("unexpected EHUNAM development recording")
        label, (power, ticks) = input_windows(root / name, name)
        corpus.add("ehunam_exposed", "train", name, label, power, ticks, item["sha256"], phase_start=0)


def build(previous, run, sources, ehunam):
    if sha256(previous / "selection.json") != V2_SELECTION:
        raise ValueError("original V2 selection receipt differs")
    previous_data, _, _ = training.load_corpus(previous)
    added = Corpus()
    source = add_scheurer(added, sources)
    exposed = Corpus()
    add_exposed_ehunam(exposed, ehunam, previous)
    for block in [previous_data, *exposed.blocks]:
        block["x"] = to_coarse(block["x"])
    all_blocks = [previous_data, *added.blocks, *exposed.blocks]
    merged = {key: np.concatenate([b[key] for b in all_blocks]) for key in previous_data}
    v2.protect_splits(merged)
    run.mkdir(parents=True, exist_ok=False)
    np.savez_compressed(run / "corpus.npz", **merged)
    counts = Counter(f"{s}/{p}/{int(y)}" for s, p, y in zip(merged["source"], merged["split"], merged["y"], strict=True))
    write_json(run / "intake.json", {"corpus_sha256": sha256(run / "corpus.npz"),
               "v2_selection_sha256": V2_SELECTION, "scheurer": source,
               "inventory": added.inventory + exposed.inventory,
               "counts": dict(sorted(counts.items()))})
    training.log({"corpus": dict(sorted(counts.items())), "scheurer": source})


def inputs(x, view):
    temporal = x - x[:, :2].median(dim=1, keepdim=True).values
    if view == "temporal":
        return temporal
    if view == "differential":
        return temporal - temporal.median(dim=-1, keepdim=True).values
    raise ValueError("unrecognised input view")


def fingerprint():
    return {Path(p).name: sha256(Path(p)) for p in (__file__, v2.__file__, training.__file__)}


def load_coarse(run):
    intake = json.loads((run / "intake.json").read_text(encoding="utf-8"))
    path = run / "corpus.npz"
    if sha256(path) != intake["corpus_sha256"]:
        raise ValueError("long-static corpus checksum mismatch")
    with np.load(path, allow_pickle=False) as archive:
        data = {k: archive[k] for k in archive.files}
    if (data["x"].shape != (len(data["y"]), COARSE_FRAMES, BINS) or not np.isfinite(data["x"]).all() or
            not np.array_equal(data["source"] == "site", data["y"] < 0)):
        raise ValueError("invalid long-static corpus inputs or truth")
    return data, torch.from_numpy(data["x"]), torch.from_numpy(data["level"])


def fit_coarse(data, x, level, train, val, site, variant, seed, folder):
    if variant != "mixed_ssl":
        return training.fit(data, x, level, train, val, site, variant, seed, folder)
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    model = training.Net(variant)
    p = training.weights(data, train, supervised=False)
    opt = torch.optim.AdamW(model.parameters(), lr=.0015)
    seen = set()
    time = torch.arange(COARSE_FRAMES)[None, :]
    for _ in range(training.SSL_STEPS):
        native = rng.choice(site, size=training.BATCH // 2)
        seen.update(native.tolist())
        idx = np.r_[rng.choice(train, size=training.BATCH // 2, p=p), native]
        batch = x[idx]
        lengths = torch.from_numpy(rng.integers(2, 4, size=len(batch)))
        starts = torch.from_numpy(rng.integers(2, COARSE_FRAMES - lengths.numpy()))
        ends = starts + lengths
        mask = (time >= starts[:, None]) & (time < ends[:, None])
        rows = torch.arange(len(batch))
        alpha = ((time - starts[:, None] + 1) / (lengths[:, None] + 1)).clamp(0, 1)
        base = torch.lerp(batch[rows, starts - 1][:, None], batch[rows, ends][:, None], alpha.unsqueeze(-1))
        pred = base + model.decoder(model.encode(batch, mask)).transpose(1, 2)
        loss = (pred[mask] - batch[mask]).square().mean()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
    name = f"{variant}-{seed}"
    pretrain = folder / f"{name}-pretrain.pt"
    torch.save(model.state_dict(), pretrain)
    rng = np.random.default_rng(seed + 100)
    opt = torch.optim.AdamW(model.parameters(), lr=.002)
    p = training.weights(data, train)
    truth = torch.from_numpy(data["y"].astype(np.int64))
    best, best_epoch, best_score = None, 0, -1
    path = folder / f"{name}.pt"
    for epoch in range(1, training.EPOCHS + 1):
        model.train()
        for _ in range(training.STEPS_PER_EPOCH):
            idx = rng.choice(train, size=training.BATCH, p=p)
            loss = training.partial_loss(model(x[idx], level[idx]), truth[idx])
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
        report = training.score_sources(data, val, training.predict(model, x, level, val))
        score = training.validation_score(report)
        if score > best_score:
            best, best_epoch, best_score = report, epoch, score
            torch.save(model.state_dict(), path)
    result = {"name": name, "variant": variant, "seed": seed, "epoch": best_epoch,
              "validation_score": best_score, "validation": best, "native_pretrain_unique": len(seen),
              "checkpoint_sha256": sha256(path), "pretrain_sha256": sha256(pretrain)}
    training.log({k: v for k, v in result.items() if k != "validation"})
    return result


def fit(run):
    if (run / "selection.json").exists():
        raise ValueError("long-static model already frozen")
    data, x, level = load_coarse(run)
    train, validation, site = (np.flatnonzero(data["split"] == s) for s in ("train", "validation", "site_train"))
    for ids in (train, validation):
        if set(data["y"][ids][data["source"][ids] == "scheurer260"]) != {0, 1, 2}:
            raise ValueError("new source does not supply all three labelled classes")
    models = []
    for view in VIEW_NAMES:
        target = run / view
        target.mkdir(exist_ok=True)
        tensor = inputs(x, view)
        for method in ("scratch", "mixed_ssl"):
            for seed in training.SEEDS:
                row = fit_coarse(data, tensor, level, train, validation, site, method, seed, target)
                models.append({**row, "view": view, "method": f"{view}/{method}"})
    control = training.fit(data, x, level, train, validation, site, "gain_control", training.SEEDS[0], run)
    models.append({**control, "view": "level_control", "method": "level_control"})
    mean = {k: float(np.mean([r["validation_score"] for r in models if r["method"] == k]))
            for k in sorted({r["method"] for r in models})}
    method = max((k for k in mean if k != "level_control"), key=mean.get)
    selected = max((r for r in models if r["method"] == method), key=lambda r: r["validation_score"])
    write_json(run / "selection.json", {"frozen_utc": training.now(), "code": fingerprint(),
               "corpus_sha256": sha256(run / "corpus.npz"), "validation_scores": mean,
               "selected": f"{selected['view']}/{selected['name']}", "models": models})
    training.log({"selected": f"{selected['view']}/{selected['name']}", "validation_scores": mean})


def models(run):
    selection = json.loads((run / "selection.json").read_text(encoding="utf-8"))
    if selection["code"] != fingerprint() or selection["corpus_sha256"] != sha256(run / "corpus.npz"):
        raise ValueError("frozen long-static inputs changed")
    for row in selection["models"]:
        view, variant = row["view"], row["variant"]
        folder = run if view == "level_control" else run / view
        path = folder / f"{row['name']}.pt"
        if sha256(path) != row["checkpoint_sha256"]:
            raise ValueError("frozen checkpoint changed")
        model = training.Net(variant)
        model.load_state_dict(torch.load(path, weights_only=True))
        yield f"{view}/{row['name']}", view, model


def evaluate(run):
    if (run / "evaluation.json").exists():
        raise ValueError("long-static test already evaluated")
    data, x, level = load_coarse(run)
    test = np.flatnonzero(data["split"] == "long_holdout")
    regression = np.flatnonzero(data["split"] == "regression")
    if set(data["y"][test]) != {0, 1, 2} or not ((data["age"][test] >= 130) & (data["y"][test] == 1)).any():
        raise ValueError("frozen holdout lacks the three classes or long stationary truth")
    results = {}
    predictions = {"truth": data["y"][test], "age_seconds": data["age"][test], "phase": data["group"][test]}
    for name, view, model in models(run):
        t = x if view == "level_control" else inputs(x, view)
        p = training.predict(model, t, level, test)
        predictions[name.replace("/", "_")] = p
        results[name] = {"long_holdout": training.score_sources(data, test, p)["scheurer260"],
                         "regression": training.score_sources(data, regression,
                                                              training.predict(model, t, level, regression))}
    np.savez_compressed(run / "predictions.npz", **predictions)
    write_json(run / "evaluation.json", {"evaluated_utc": training.now(), "runtime_parity": False,
               "selection_sha256": sha256(run / "selection.json"), "promoted": False,
               "test_scope": "distinct day, same public room/link/participant; Mobile is coarse",
               "predictions_sha256": sha256(run / "predictions.npz"), "models": results})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("build", "fit", "evaluate"))
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--sources", type=Path)
    parser.add_argument("--ehunam", type=Path)
    args = parser.parse_args()
    if args.action == "build":
        if not (args.previous and args.sources and args.ehunam):
            parser.error("build requires --previous, --sources, --ehunam")
        build(args.previous, args.run, args.sources, args.ehunam)
        return
    torch.set_num_threads(2)
    torch.use_deterministic_algorithms(True)
    lock = args.run / "training.lock"
    with lock.open("x") as f:
        f.write(str(os.getpid()))
    try:
        (fit if args.action == "fit" else evaluate)(args.run)
    finally:
        lock.unlink()


if __name__ == "__main__":
    main()
