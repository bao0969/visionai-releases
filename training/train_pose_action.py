"""Train and measure the pose action candidate: two danger classes, five normal ones.

Inputs are the behavior-dataset manifests written by ``ingest_sphar.py`` and
``ingest_gmdcsa24.py`` (``ingest_meva.py`` and ``ingest_caucafall.py`` manifests
work too) and the skeletons from ``extract_clip_poses.py``. Each clip is cut
into 2 s windows (``pose_action_features.py``); a window takes its clip's
class, except in GMDCSA-24 and CAUCAFall fall clips, where only windows centred
on the first ``FALL_SPAN_S`` seconds of the fall are ``falling``, windows that
end before it take the activity of the moment, and the rest are not trained on.

Classes: ``fighting`` (punch, kick, push) and ``falling`` are the danger classes.
The normal ones are ``walking``, ``running``, ``sitting_down``, ``standing_up``,
``bending``, ``using_phone``, ``calling_phone`` (the last four come from the
MEVA/CAUCAFall manifests when those are passed), ``interaction_or_gesture``
(handshake, hug, pointing, waving: the fight look-alikes) and ``other_normal``.
A class with no training windows is simply never predicted.

A clip's danger score is its highest window probability, as a live loop would
alarm on its worst moment. Measured three ways, none of them a camera:

1. pooled out-of-fold scores over every trainable clip, folds by recording
   group (the most data per number);
2. the fixed test split, with thresholds chosen on validation;
3. benchmark-only clips (BIT-Interaction, CASIA), never trained on.

Usage:
    python training/train_pose_action.py --manifest behavior-dataset/manifests/sphar.jsonl \
        --manifest behavior-dataset/manifests/gmdcsa24.jsonl \
        --poses datasets/prepared/pose-actions/poses --out reports/pose-action-candidate
"""
from __future__ import annotations

import argparse
import hashlib
import json
import pickle
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

from training.pose_action_features import FEATURES, clip_windows, mirror
from training.public_action_splits import split_summary

DANGER = ("fighting", "falling")
CLASSES = ("fighting", "falling", "walking", "running", "sitting_down", "standing_up", "bending", "using_phone",
           "calling_phone", "interaction_or_gesture", "other_normal")
FOLDER_TO_CLASS = {
    "punching": "fighting",
    "fighting": "fighting",
    "falling": "falling",
    "walking": "walking",
    "running": "running",
    "sitting_down": "sitting_down",
    "standing_up": "standing_up",
    "bending": "bending",
    "using_phone": "using_phone",
    "calling_phone": "calling_phone",
    "hard-negatives": "interaction_or_gesture",
    "normal": "other_normal",
    "sitting": "other_normal",
    "standing": "other_normal",
}
SEGMENT_TO_CLASS = {"walking": "walking"}
FALL_SPAN_S = 2.5
FALL_LEAD_S = 0.25
SEED = 20261028


def window_label(record: dict, window: dict) -> str | None:
    """Training class of one window, None when it is neither clearly before nor during a fall."""
    clip_class = FOLDER_TO_CLASS.get(record["visionai_label"])
    segments = record.get("segments")
    if not segments:
        if clip_class == "falling" and record.get("first_fall_s") is not None:
            # CAUCAFall gives a first fall frame but no segments.
            segments = [{"label": "falling", "start_s": record["first_fall_s"], "end_s": 1e9}]
        else:
            return clip_class
    mid = (window["start_s"] + window["end_s"]) / 2
    falls = [s for s in segments if s["label"] == "falling"]
    if falls:
        onset = falls[0]["start_s"]
        if onset - FALL_LEAD_S <= mid <= onset + FALL_SPAN_S:
            return "falling"
        if window["end_s"] >= onset:
            return None
    for segment in segments:
        if segment["label"] != "falling" and segment["start_s"] <= mid <= segment["end_s"]:
            return SEGMENT_TO_CLASS.get(segment["label"], "other_normal")
    return "other_normal" if clip_class == "falling" else clip_class


def load_clips(manifests: list[Path], poses: Path) -> tuple[list[dict], Counter]:
    clips, missing = [], Counter()
    for manifest in manifests:
        for line in manifest.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            record = json.loads(line)
            if record["visionai_label"] not in FOLDER_TO_CLASS:
                missing["unmapped_label"] += 1
                continue
            path = poses / f"{record['sample_id']}.npz"
            if not path.exists():
                missing["no_pose_file"] += 1
                continue
            data = np.load(path)
            windows = clip_windows(data["kp"], data["present"], data["t"])
            if not windows:
                missing["no_scorable_window"] += 1
                continue
            # Training also sees every clip mirrored: a punch with the left hand
            # is still a punch. Scoring uses the clip as filmed.
            mirrored = clip_windows(mirror(data["kp"], float(data["width"])), data["present"], data["t"])
            for window in windows + mirrored:
                window["label"] = window_label(record, window)
            record["clip_class"] = FOLDER_TO_CLASS[record["visionai_label"]]
            record["windows"] = windows
            record["mirrored_windows"] = mirrored
            record.setdefault("trainable", record.get("split") in ("train", "val", "test"))
            clips.append(record)
    return clips, missing


def stack(clips: list[dict], augment: bool = False) -> tuple[np.ndarray, np.ndarray]:
    X, y = [], []
    for clip in clips:
        for window in clip["windows"] + (clip["mirrored_windows"] if augment else []):
            if window["label"] is not None:
                X.append(window["features"])
                y.append(CLASSES.index(window["label"]))
    return np.array(X).reshape(-1, FEATURES), np.array(y, dtype=int)


def make_model(kind: str):
    from sklearn.ensemble import HistGradientBoostingClassifier
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler

    if kind == "logreg":
        return make_pipeline(StandardScaler(), LogisticRegression(C=0.3, max_iter=4000, class_weight="balanced"))
    if kind == "hgb":
        return HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15,
                                              l2_regularization=1.0, class_weight="balanced", random_state=SEED)
    raise ValueError(kind)


def full_proba(model, X: np.ndarray) -> np.ndarray:
    """Probabilities over CLASSES even when a class was absent from the fit."""
    proba = np.zeros((len(X), len(CLASSES)))
    if len(X):
        proba[:, model.classes_] = model.predict_proba(X)
    return proba


def score_clips(model, clips: list[dict]) -> list[dict]:
    rows = []
    for clip in clips:
        proba = full_proba(model, np.stack([w["features"] for w in clip["windows"]]))
        top = proba.mean(axis=0).argmax()
        rows.append({"sample_id": clip["sample_id"], "source": clip["source"], "split": clip["split"],
                     "clip_class": clip["clip_class"], "source_label": clip.get("source_label"),
                     "predicted_class": CLASSES[top],
                     **{f"{name}_score": float(proba[:, CLASSES.index(name)].max()) for name in DANGER}})
    return rows


def auroc(positive: list[float], negative: list[float]) -> float | None:
    if not positive or not negative:
        return None
    pos, neg = np.array(positive), np.array(negative)
    wins = (pos[:, None] > neg[None]).sum() + 0.5 * (pos[:, None] == neg[None]).sum()
    return round(float(wins / (len(pos) * len(neg))), 4)


def danger_metrics(rows: list[dict], name: str, threshold: float | None) -> dict:
    pos = [r[f"{name}_score"] for r in rows if r["clip_class"] == name]
    neg = [r[f"{name}_score"] for r in rows if r["clip_class"] != name]
    result = {"positives": len(pos), "negatives": len(neg), "auroc": auroc(pos, neg)}
    if threshold is not None:
        tp = sum(s >= threshold for s in pos)
        fp = sum(s >= threshold for s in neg)
        result.update({"threshold": threshold, "tp": tp, "fn": len(pos) - tp, "fp": fp,
                       "recall": round(tp / len(pos), 4) if pos else None,
                       "precision": round(tp / (tp + fp), 4) if tp + fp else None,
                       "false_alarm_rate": round(fp / len(neg), 4) if neg else None})
        per_class = defaultdict(lambda: [0, 0])
        for r in rows:
            if r["clip_class"] != name:
                per_class[r["clip_class"]][0] += r[f"{name}_score"] >= threshold
                per_class[r["clip_class"]][1] += 1
        result["false_alarms_by_class"] = {k: f"{a}/{b}" for k, (a, b) in sorted(per_class.items())}
    return result


def choose_threshold(rows: list[dict], name: str) -> float:
    """Highest-F1 clip threshold on validation; ties go to the higher (fewer alarms) one."""
    candidates = np.round(np.arange(0.05, 0.96, 0.05), 2)
    best, best_f1 = 0.5, -1.0
    for threshold in candidates:
        m = danger_metrics(rows, name, float(threshold))
        if not m["positives"]:
            continue
        f1 = 2 * m["tp"] / (2 * m["tp"] + m["fp"] + m["fn"])
        if f1 >= best_f1:
            best, best_f1 = float(threshold), f1
    return best


def window_report(model, clips: list[dict]) -> dict:
    X, y = stack(clips)
    if not len(X):
        return {"windows": 0}
    pred = full_proba(model, X).argmax(axis=1)
    confusion = np.zeros((len(CLASSES), len(CLASSES)), dtype=int)
    for t, p in zip(y, pred, strict=True):
        confusion[t, p] += 1
    recall = {CLASSES[i]: round(confusion[i, i] / confusion[i].sum(), 4) for i in range(len(CLASSES)) if confusion[i].sum()}
    precision = {CLASSES[i]: round(confusion[i, i] / confusion[:, i].sum(), 4)
                 for i in range(len(CLASSES)) if confusion[:, i].sum()}
    # Count the union of observed and predicted classes. A missed class with
    # no predictions, or a spurious class absent from truth, contributes zero.
    support = confusion.sum(axis=1) + confusion.sum(axis=0)
    f1 = [2 * confusion[i, i] / support[i] for i in range(len(CLASSES)) if support[i]]
    return {"windows": int(len(X)), "accuracy": round(float((pred == y).mean()), 4),
            "macro_f1": round(float(np.mean(f1)), 4) if f1 else None, "recall": recall, "precision": precision,
            "confusion": {"classes": list(CLASSES), "rows_true_cols_predicted": confusion.tolist()}}


def out_of_fold(kind: str, clips: list[dict], folds: int) -> list[dict]:
    """Every clip scored by a model that never saw its recording group."""
    groups = sorted({c["split_group"] for c in clips})
    order = sorted(groups, key=lambda g: hashlib.sha256(f"{SEED}:{g}".encode()).hexdigest())
    fold_of = {g: i % folds for i, g in enumerate(order)}
    rows = []
    for fold in range(folds):
        train = [c for c in clips if fold_of[c["split_group"]] != fold]
        held = [c for c in clips if fold_of[c["split_group"]] == fold]
        if not held:
            continue
        X, y = stack(train, augment=True)
        model = make_model(kind).fit(X, y)
        rows += score_clips(model, held)
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, action="append", required=True)
    parser.add_argument("--poses", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True, help="report directory")
    parser.add_argument("--checkpoint", type=Path, default=Path("training/checkpoints/pose_action_v1.pkl"))
    parser.add_argument("--folds", type=int, default=5)
    parser.add_argument("--models", default="logreg,hgb", help="comma-separated candidates; validation picks one")
    args = parser.parse_args(argv)

    clips, missing = load_clips(args.manifest, args.poses)
    trainable = [c for c in clips if c["trainable"] and c["split"] in ("train", "val", "test")]
    benchmark = [c for c in clips if c["split"] == "benchmark"]
    leakage = split_summary([{"split": c["split"], "split_group": c["split_group"], "visionai_label": c["clip_class"]}
                             for c in trainable])
    if leakage["leakage_check"] != "PASSED":
        print(json.dumps({"status": "NOT TRAINED", "reason": "group leakage", "groups": leakage["leaked_groups"]}))
        return 2
    by_split = {name: [c for c in trainable if c["split"] == name] for name in ("train", "val", "test")}
    if any(not by_split[name] for name in by_split):
        print(json.dumps({"status": "NOT TRAINED", "reason": "an empty split"}))
        return 2

    selection = {}
    models = {}
    for kind in args.models.split(","):
        X, y = stack(by_split["train"], augment=True)
        models[kind] = make_model(kind).fit(X, y)
        val_rows = score_clips(models[kind], by_split["val"])
        selection[kind] = {"val_windows": window_report(models[kind], by_split["val"]),
                           **{f"val_{n}_auroc": danger_metrics(val_rows, n, None)["auroc"] for n in DANGER}}
    # Validation decides the model: mean danger AUROC, then window macro F1.
    chosen = max(selection, key=lambda k: (np.mean([selection[k][f"val_{n}_auroc"] or 0 for n in DANGER]),
                                           selection[k]["val_windows"]["macro_f1"] or 0))
    model = models[chosen]
    val_rows = score_clips(model, by_split["val"])
    thresholds = {n: choose_threshold(val_rows, n) for n in DANGER}
    test_rows = score_clips(model, by_split["test"])
    bench_rows = score_clips(model, benchmark)
    oof_rows = out_of_fold(chosen, trainable, args.folds)

    def per_source(rows):
        result = {}
        for source in sorted({r["source"] for r in rows}):
            subset = [r for r in rows if r["source"] == source]
            result[source] = {n: danger_metrics(subset, n, thresholds[n]) for n in DANGER}
        return result

    counts = {name: dict(Counter(c["clip_class"] for c in group)) for name, group in by_split.items()}
    counts["benchmark"] = dict(Counter(c["clip_class"] for c in benchmark))
    window_counts = {name: dict(Counter(CLASSES[i] for i in stack(group)[1])) for name, group in by_split.items()}
    report = {
        "status": "CANDIDATE_NOT_PROMOTED",
        "model": chosen,
        "classes": list(CLASSES),
        "danger_classes": list(DANGER),
        "features": FEATURES,
        "clips": counts,
        "train_windows": window_counts,
        "skipped": dict(missing),
        "leakage_check": leakage["leakage_check"],
        "groups": leakage["groups"],
        "selection_on_val": selection,
        "thresholds_from_val": thresholds,
        "out_of_fold": {"folds": args.folds, **{n: danger_metrics(oof_rows, n, thresholds[n]) for n in DANGER},
                        "by_source": per_source(oof_rows)},
        "val": {n: danger_metrics(val_rows, n, thresholds[n]) for n in DANGER},
        "test": {**{n: danger_metrics(test_rows, n, thresholds[n]) for n in DANGER},
                 "windows": window_report(model, by_split["test"]), "by_source": per_source(test_rows)},
        "benchmark_only": per_source(bench_rows),
    }
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "pose-action-evaluation.json").write_text(json.dumps(report, indent=1), encoding="utf-8")
    with (args.out / "clip-scores.jsonl").open("w", encoding="utf-8") as f:
        for row in [*({**r, "protocol": "out_of_fold"} for r in oof_rows), *({**r, "protocol": "test"} for r in test_rows),
                    *({**r, "protocol": "benchmark"} for r in bench_rows)]:
            f.write(json.dumps(row) + "\n")
    args.checkpoint.parent.mkdir(parents=True, exist_ok=True)
    payload = pickle.dumps({"model": model, "classes": CLASSES, "thresholds": thresholds, "features": FEATURES})
    args.checkpoint.write_bytes(payload)
    report["checkpoint_sha256"] = hashlib.sha256(payload).hexdigest()
    (args.out / "pose-action-evaluation.json").write_text(json.dumps(report, indent=1), encoding="utf-8")
    print(json.dumps({"status": report["status"], "model": chosen, "thresholds": thresholds,
                      "oof": {n: report["out_of_fold"][n]["auroc"] for n in DANGER},
                      "test": {n: {k: report["test"][n].get(k) for k in ("auroc", "recall", "false_alarm_rate")} for n in DANGER},
                      "benchmark": {s: {n: v[n]["auroc"] for n in DANGER} for s, v in report["benchmark_only"].items()}},
                     indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
