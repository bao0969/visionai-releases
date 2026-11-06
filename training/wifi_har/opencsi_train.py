"""Room-held-out research: train envA (both chips), select envB, freeze, test envC.

Learns occupancy AND moving-vs-still, with reserved, annotated empty calibration.
Research representation R has no confirmed firmware parity and cannot ship.
"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path

import numpy as np
from threadpoolctl import threadpool_limits

from .data import sha256
from .home_models import Logistic, load
from .home_train import measured, write_json
from .opencsi_data import SPLITS, prepare, unpack


def read_split(args, split):
    batches = [prepare(args.root, trial, args.cache) for trial, role in SPLITS.items() if role == split]
    return {**{k: np.concatenate([b[k] for b in batches]) for k in ("x", "y", "age", "owner", "start")},
            "audit": [json.loads(str(b["audit"])) for b in batches]}


def truth(y, task):
    return (y != 0).astype(int) if task == "occupancy" else (y == 2).astype(int)


def operating_point(y, scores, threshold, task):
    binary = truth(y, task)
    metric = measured(binary, scores, threshold)
    by_class = {str(i): {"windows": int((y == i).sum()),
                        "positive_share": float((scores[y == i] >= threshold).mean())}
                for i in range(3) if (y == i).any()}
    if len(by_class) != 3:
        raise ValueError("all three truth phases required for model selection")
    worst_false = by_class["0"]["positive_share"] if task == "occupancy" else max(
        by_class["0"]["positive_share"], by_class["1"]["positive_share"])
    worst_recall = min(by_class["1"]["positive_share"], by_class["2"]["positive_share"]) if task == "occupancy" else by_class["2"]["positive_share"]
    return {**metric, "by_class": by_class, "worst_false_rate": worst_false,
            "worst_positive_recall": worst_recall}


def rank(metric):
    false = metric["worst_false_rate"]
    return false <= .05, metric["worst_positive_recall"] if false <= .05 else -false, metric["macro_f1"], -false


def hashes():
    return {n: sha256(Path(__file__).parent / n) for n in ("opencsi_data.py", "opencsi_train.py", "home_models.py")}


def train(args):
    args.output.mkdir(parents=True, exist_ok=True)
    if (args.output / "selection.json").exists():
        raise ValueError("run already frozen; do not tune against its exposed test")
    receipt = unpack(args.root)
    training, validation = read_split(args, "train"), read_split(args, "validation")
    selected, rows = {}, []
    for task in ("occupancy", "moving"):
        winner = None
        for c, gamma in ((.01, 0), (.1, 0), (1., 0), (10., 0), (1., 1.), (10., 1.), (1., 10.), (10., 10.)):
            model = Logistic(c=c, gamma=gamma).fit(training["x"], truth(training["y"], task))
            score = model.predict_proba(validation["x"])[:, 1]
            threshold, metric = max(((float(t), operating_point(validation["y"], score, t, task))
                                     for t in np.arange(.05, .96, .05)), key=lambda item: (*rank(item[1]), -item[0]))
            row = {"task": task, "C": c, "gamma": gamma, "threshold": threshold,
                   "validation": metric, "fit": model.fit_info}
            print(json.dumps(row), flush=True)
            rows.append(row)
            if winner is None or rank(metric) > rank(winner["validation"]):
                winner = row
                model.save(args.output / f"{task}.npz")
        selected[task] = {**winner, "sha256": sha256(args.output / f"{task}.npz")}
    write_json(args.output / "validation-search.json", rows)
    write_json(args.output / "selection.json", {"selected": selected, "code_sha256": hashes(),
        "frozen_at_utc": datetime.now(timezone.utc).isoformat(), "archive": receipt,
        "training_audit": training["audit"], "validation_audit": validation["audit"],
        "test_opened": False, "runtime_parity": False, "empty_bootstrap_required": True,
        "limits": ["56 links share one subject/room trial; they are NOT independent room sessions",
                   "server arrival times and supplied 52/256 CSI pairs; R-sparse differs from firmware A",
                   "strict A intake has zero dense windows; sparse research uses >=20% observed slots, no jitter/FFT or imputation",
                   "target empty bootstrap is declared truth, never inferred from a quiet office"]})


def classify(y, presence, moving):
    prediction = np.where(moving, 2, np.where(presence, 1, 0))
    matrix = np.zeros((3, 3), int)
    np.add.at(matrix, (y, prediction), 1)
    recall = np.divide(np.diag(matrix), matrix.sum(1), out=np.zeros(3), where=matrix.sum(1) != 0)
    f1 = np.divide(2 * np.diag(matrix), matrix.sum(1) + matrix.sum(0), out=np.zeros(3), where=(matrix.sum(1) + matrix.sum(0)) != 0)
    return {"windows": len(y), "confusion_empty_static_moving": matrix.tolist(), "recall": recall.tolist(),
            "macro_f1": float(f1.mean()), "support": matrix.sum(1).tolist()}


def evaluate(args):
    if (args.output / "test.json").exists():
        raise ValueError("test already exposed; use saved results")
    selection = json.loads((args.output / "selection.json").read_text())
    if selection["code_sha256"] != hashes():
        raise ValueError("code changed after model freeze")
    test = read_split(args, "test")
    scores, reports, decisions = {}, {}, {}
    for task in ("occupancy", "moving"):
        chosen = selection["selected"][task]
        if chosen["sha256"] != sha256(args.output / f"{task}.npz"):
            raise ValueError("checkpoint changed after model freeze")
        scores[task] = load(args.output / f"{task}.npz").predict_proba(test["x"])[:, 1]
        decisions[task] = scores[task] >= chosen["threshold"]
        reports[task] = operating_point(test["y"], scores[task], chosen["threshold"], task)
    still_late = (test["y"] == 1) & (test["age"] >= 130)
    tail_empty = (test["y"] == 0) & (test["age"] < 120)
    result = {"selection_sha256": sha256(args.output / "selection.json"), "audit": test["audit"],
        "tasks": reports, "combined": classify(test["y"], decisions["occupancy"], decisions["moving"]),
        "still_after_130s": classify(test["y"][still_late], decisions["occupancy"][still_late], decisions["moving"][still_late]),
        "trailing_empty": classify(test["y"][tail_empty], decisions["occupancy"][tail_empty], decisions["moving"][tail_empty]),
        "qualified_for_production": False, "runtime_parity": False,
        "limitations": selection["limits"], "evaluated_at_utc": datetime.now(timezone.utc).isoformat()}
    np.savez_compressed(args.output / "test-predictions.npz", **scores, y=test["y"], owner=test["owner"], start=test["start"], age=test["age"])
    write_json(args.output / "test.json", result)
    print(json.dumps({k: v for k, v in result.items() if k != "audit"}), flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("stage", choices=("train", "evaluate"))
    p.add_argument("--root", type=Path, required=True)
    p.add_argument("--cache", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    args = p.parse_args()
    with threadpool_limits(limits=4):
        {"train": train, "evaluate": evaluate}[args.stage](args)


if __name__ == "__main__":
    main()
