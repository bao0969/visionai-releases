"""CPU occupancy experiment; select on session 2, freeze BEFORE reading session 3.

Never promotes a model. Public-data success cannot establish office accuracy.
No walking class exists in HomeOccupancy. Persist checkpoints and probabilities
so a later run cannot silently tune against the same supposedly unseen test.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import time

os.environ.setdefault("OMP_NUM_THREADS", "4")
os.environ.setdefault("MKL_NUM_THREADS", "4")

import numpy as np
import scipy
from threadpoolctl import threadpool_limits

from .data import duplicate_audit, inventory, read_reports, sha256, window_hashes
from .home_data import HASHES, REVISION, partition, prepare, report_windows
from .home_models import Logistic, Temporal, load


def features(x, view="shape"):
    """110 runtime-report statistics; fit scaling exclusively on training rows."""
    if view == "sequence":
        return np.asarray(x, np.float32)
    x = np.asarray(x, np.float64)
    centered = x - x.mean(axis=1, keepdims=True)
    blocks = [x.mean(1), x.std(1), *[np.quantile(x, q, axis=1) for q in (.1, .5, .9)]]
    for lag in (1, 5):
        left, right = centered[:, :-lag], centered[:, lag:]
        denominator = np.sqrt((left ** 2).mean(1) * (right ** 2).mean(1))
        blocks.append((left * right).mean(1) / np.maximum(denominator, 1e-6))
    power = abs(np.fft.rfft(centered, axis=1)) ** 2 / x.shape[1] ** 2
    freq = np.fft.rfftfreq(x.shape[1], d=.2)
    for low, high in ((0, .5), (.5, 1.5), (1.5, 2.51)):
        blocks.append(power[:, (freq > low) & (freq <= high)].sum(1))
    full = np.concatenate(blocks, axis=1).astype(np.float32)
    if view == "shape":
        return full
    if view == "dynamics":
        return np.concatenate([blocks[0][:, 8:10], blocks[1], *blocks[5:]], axis=1).astype(np.float32)
    if view == "jitter":
        return full.reshape(len(x), 10, 11)[:, :, 8:10].reshape(len(x), 20)
    raise ValueError("unknown feature view")


def measured(y, probabilities, threshold, activities=None):
    y = np.asarray(y, int)
    prediction = np.asarray(probabilities) >= threshold
    tp, tn = int((prediction & (y == 1)).sum()), int((~prediction & (y == 0)).sum())
    fp, fn = int((prediction & (y == 0)).sum()), int((~prediction & (y == 1)).sum())
    result = {"windows": len(y), "confusion_empty_present": [[tn, fp], [fn, tp]],
              "empty_false_presence_rate": fp / (tn + fp) if tn + fp else None,
              "present_recall": tp / (tp + fn) if tp + fn else None,
              "macro_f1": ((2 * tn / max(2 * tn + fp + fn, 1)) +
                           (2 * tp / max(2 * tp + fp + fn, 1))) / 2}
    if activities is not None:
        result["by_activity"] = {}
        for label in sorted(set(activities)):
            mask = np.asarray(activities) == label
            result["by_activity"][str(label)] = {"windows": int(mask.sum()),
                                                "present_share": float(prediction[mask].mean())}
    return result


def rank(metrics):
    """Prefer <=5% empty false decisions, then worst occupied activity recall."""
    false = metrics["empty_false_presence_rate"]
    recalls = [v["present_share"] for k, v in metrics["by_activity"].items() if k != "empty"]
    worst = min(recalls)
    return (false <= .05, worst if false <= .05 else -false,
            metrics["macro_f1"], -false)


def candidates():
    # Protocol fixed before session 3 is opened. No random-window split.
    for view in ("shape", "dynamics", "jitter"):
        for c in (.01, .1, 1, 10):
            yield view, f"logistic_C{c}", Logistic(c=c)
        for gamma in (.1, 1., 10.):
            for c in (1., 10.):
                yield view, f"rbf_gamma{gamma}_C{c}", Logistic(c=c, gamma=gamma)
    for kind in ("cnn", "tcn"):
        yield "sequence", kind, Temporal(kind)


def code_hashes():
    folder = Path(__file__).parent
    names = ("home_data.py", "home_train.py", "home_models.py", "models.py")
    return {n: sha256(folder / n) for n in names}


def load_split(root, cache, split):
    batches = [(n, prepare(root, n, cache)) for n in HASHES if partition(n) == split]
    return {"x": np.concatenate([b["x"] for _, b in batches]),
            "drift": np.concatenate([b["drift"] for _, b in batches]),
            "nuisance": np.concatenate([b["nuisance"] for _, b in batches]),
            "starts": np.concatenate([b["starts"] for _, b in batches]),
            "y": np.concatenate([np.full(len(b["x"]), int(not n.startswith("empty"))) for n, b in batches]),
            "activity": np.concatenate([np.full(len(b["x"]), n.split("_")[0]) for n, b in batches]),
            "owner": np.concatenate([np.full(len(b["x"]), n) for n, b in batches]),
            "audits": [json.loads(str(b["audit"])) for _, b in batches]}


def write_json(path, data):
    path = Path(path)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    temp.replace(path)


def train(args):
    args.output.mkdir(parents=True, exist_ok=True)
    selected_file = args.output / "selection.json"
    if selected_file.exists():
        raise ValueError("selection already frozen; use evaluate, never overwrite a test-exposed run")
    train_data, val = load_split(args.root, args.cache, "train"), load_split(args.root, args.cache, "validation")
    duplicates = duplicate_audit(window_hashes(np.concatenate([train_data["x"], val["x"]])),
        {"train": range(len(train_data["x"])),
         "validation": range(len(train_data["x"]), len(train_data["x"]) + len(val["x"]))})
    if duplicates:
        raise ValueError("duplicate windows across development sessions")
    rows, winner = [], None
    start = time.time()
    for view, name, model in candidates():
        tx, vx = features(train_data["x"], view), features(val["x"], view)
        with threadpool_limits(limits=4):
            model.fit(tx, train_data["y"], (vx, val["y"]))
            scores = model.predict_proba(vx)[:, 1]
        operating_points = [(t, measured(val["y"], scores, t, val["activity"]))
                            for t in np.arange(.05, .96, .05)]
        threshold, metric = max(operating_points, key=lambda item: (*rank(item[1]), -item[0]))
        row = {"view": view, "model": name, "threshold": float(threshold),
               "validation": metric, "fit": model.fit_info}
        rows.append(row)
        print(json.dumps(row), flush=True)
        if winner is None or rank(metric) > rank(winner["validation"]):
            winner = row.copy()
            winner["checkpoint"] = "candidate.pt" if isinstance(model, Temporal) else "candidate.npz"
            model.save(args.output / winner["checkpoint"])
        write_json(args.output / "validation-search.json", rows)
    # Nuisance-only negative control is never eligible for selection.
    control = Logistic(c=1)
    control.fit(train_data["drift"], train_data["y"])
    control.save(args.output / "drift-control.npz")
    gain_control = Logistic(c=1).fit(train_data["nuisance"], train_data["y"])
    gain_control.save(args.output / "gain-control.npz")
    winner.update({"frozen_at_utc": datetime.now(timezone.utc).isoformat(),
                   "model_sha256": sha256(args.output / winner["checkpoint"]),
                   "dataset_revision": REVISION, "train_audit": train_data["audits"],
                   "validation_audit": val["audits"], "selection_candidates": len(rows),
                   "seconds": time.time() - start, "numpy": np.__version__, "scipy": scipy.__version__,
                   "code_sha256": code_hashes(),
                   "representation": "firmware-0.6 A: 50x11 reports, 10s/2.5s stride",
                   "test_opened": False, "promotion": "forbidden without independent office ground truth",
                   "drift_control_validation": measured(val["y"], control.predict_proba(val["drift"])[:, 1], .5, val["activity"]),
                   "gain_control_validation": measured(val["y"], gain_control.predict_proba(val["nuisance"])[:, 1], .5, val["activity"])})
    write_json(selected_file, winner)
    print(json.dumps({"frozen": winner}), flush=True)


def evaluate(args):
    selection = json.loads((args.output / "selection.json").read_text())
    if (args.output / "test.json").exists():
        raise ValueError("test already evaluated; read saved evidence rather than tuning on it")
    if selection["model_sha256"] != sha256(args.output / selection["checkpoint"]):
        raise ValueError("frozen model hash mismatch")
    if selection["code_sha256"] != code_hashes():
        raise ValueError("training code changed after freeze")
    model = load(args.output / selection["checkpoint"])
    control = load(args.output / "drift-control.npz")
    gain_control = load(args.output / "gain-control.npz")
    test = load_split(args.root, args.cache, "test")
    train_data, val = load_split(args.root, args.cache, "train"), load_split(args.root, args.cache, "validation")
    lengths = [len(d["x"]) for d in (train_data, val, test)]
    bounds = np.cumsum([0, *lengths])
    duplicates = duplicate_audit(window_hashes(np.concatenate([d["x"] for d in (train_data, val, test)])),
        {k: range(bounds[i], bounds[i + 1]) for i, k in enumerate(("train", "validation", "test"))})
    if duplicates:
        raise ValueError("duplicate development/test windows")
    probabilities = model.predict_proba(features(test["x"], selection["view"]))[:, 1]
    after_hold = test["starts"] >= 130000
    result = {"selection_sha256": sha256(args.output / "selection.json"),
              "evaluated_at_utc": datetime.now(timezone.utc).isoformat(), "audit": test["audits"],
              "overall": measured(test["y"], probabilities, selection["threshold"], test["activity"]),
              "after_130s": measured(test["y"][after_hold], probabilities[after_hold],
                  selection["threshold"], test["activity"][after_hold]),
              "drift_control": measured(test["y"], control.predict_proba(test["drift"])[:, 1], .5, test["activity"]),
              "gain_control": measured(test["y"], gain_control.predict_proba(test["nuisance"])[:, 1], .5, test["activity"]),
              "cross_partition_duplicate_windows": 0,
              "limitations": ["one source room, only one held-out file per activity",
                              "overlapping windows are correlated, not independent people",
                              "sleep is not seated-office stillness; work is not walking",
                              "session and label can still be confounded; office gate is not satisfied"],
              "qualified_for_production": False}
    np.savez_compressed(args.output / "test-predictions.npz", probabilities=probabilities,
        y=test["y"], starts=test["starts"], owner=test["owner"])
    write_json(args.output / "test.json", result)
    print(json.dumps(result), flush=True)


def external(args):
    """No fitting or threshold selection; previous public sources, external to this fit."""
    selection = json.loads((args.output / "selection.json").read_text())
    if sha256(args.output / selection["checkpoint"]) != selection["model_sha256"]:
        raise ValueError("frozen model hash mismatch")
    model = load(args.output / selection["checkpoint"])
    records, _ = inventory(args.external_root)
    rows = []
    for rec in records:
        if not rec.reports.exists():
            continue  # Do not impute a cadence for missing captures.
        x, starts, _ = report_windows(read_reports(rec))
        if not len(x):
            continue
        score = model.predict_proba(features(x, selection["view"]))[:, 1]
        metric = measured(np.full(len(x), int(rec.label != 0)), score, selection["threshold"])
        rows.append({"id": rec.id, "dataset": rec.dataset, "label": rec.label,
                     "report_sha256": sha256(rec.reports), "metrics": metric,
                     "present_share": float((score >= selection["threshold"]).mean())})
        print(json.dumps(rows[-1]), flush=True)
    write_json(args.output / "external.json", {"selection_sha256": sha256(args.output / "selection.json"),
        "records": rows, "fit_on_external": False,
        "limitations": "Earlier sources are known benchmark data with time/label confounds, not fresh office validation."})


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("stage", choices=("train", "evaluate", "external"))
    p.add_argument("--root", type=Path, required=True)
    p.add_argument("--cache", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--external-root", type=Path)
    args = p.parse_args()
    with threadpool_limits(limits=4):
        {"train": train, "evaluate": evaluate, "external": external}[args.stage](args)


if __name__ == "__main__":
    main()
