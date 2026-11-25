"""Train and measure the pose action candidate: two danger classes, five normal ones.

Inputs are the behavior-dataset manifests written by ``ingest_sphar.py`` and
``ingest_gmdcsa24.py`` (``ingest_meva.py`` and ``ingest_caucafall.py`` manifests
work too) and the skeletons from ``extract_clip_poses.py``. Each clip is cut
into 3 s windows (``pose_action_features.py``); a window takes its clip's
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

``--cadence browser`` first thins each 10 Hz skeleton track to what the
dashboard's pose worker measures (one sample every 0.33-0.6 s, see
``browser_cadence``): evaluation uses one fixed draw per clip, training uses
``--draws`` random draws. ``--export`` writes the chosen model as JSON for
``lib/ai/action-model.ts`` (checked against scikit-learn before it is written),
and ``--fixture`` writes a few test windows with their skeletons, features and
probabilities so the TypeScript port can be held to the same numbers.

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

from training.pose_action_features import (
    FEATURES,
    MIN_SAMPLES,
    MIN_SPAN_S,
    STRIDE_S,
    WINDOW_S,
    browser_cadence,
    clip_windows,
    mirror,
)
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


def window_label(record: dict, window: dict, after_fall: str | None = None) -> str | None:
    """Training class of one window, None when it is neither clearly before nor during a fall.

    ``after_fall`` names the class of a window that starts once the fall span is
    over (the person is already down, still or getting up). By default such
    windows are not trained on; ``--label-after-fall`` teaches the model that
    lying after a fall is not itself a new fall, which the runtime previously
    left to a hand-written motion rule."""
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
        if after_fall is not None and window["start_s"] >= onset + FALL_SPAN_S:
            return after_fall
        if window["end_s"] >= onset:
            return None
    for segment in segments:
        if segment["label"] != "falling" and segment["start_s"] <= mid <= segment["end_s"]:
            return SEGMENT_TO_CLASS.get(segment["label"], "other_normal")
    return "other_normal" if clip_class == "falling" else clip_class


def _rng(sample_id: str, draw: int) -> np.random.Generator:
    return np.random.default_rng(int(hashlib.sha256(f"{SEED}:{sample_id}:{draw}".encode()).hexdigest()[:12], 16))


def _views(data, sample_id: str, cadence: str, draw: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    kp, present, t = data["kp"], data["present"], data["t"].astype(np.float64)
    if cadence == "browser":
        keep = browser_cadence(t, _rng(sample_id, draw))
        kp, present, t = kp[keep], present[keep], t[keep]
    return kp, present, t


def load_clips(manifests: list[Path], poses: Path, cadence: str = "native",
               draws: int = 1, augment_train_only: bool = False,
               after_fall: str | None = None) -> tuple[list[dict], Counter]:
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
            # Draw 0 is the one every score uses; draws 1.. only add training views.
            kp, present, t = _views(data, record["sample_id"], cadence, 0)
            windows = clip_windows(kp, present, t)
            if not windows:
                missing["no_scorable_window"] += 1
                continue
            # Training also sees every clip mirrored: a punch with the left hand
            # is still a punch. Scoring uses the clip as filmed.
            augment = not augment_train_only or record.get("split") == "train"
            extra = clip_windows(mirror(kp, float(data["width"])), present, t) if augment else []
            for draw in range(1, (draws if cadence == "browser" else 1) if augment else 1):
                kp_d, present_d, t_d = _views(data, record["sample_id"], cadence, draw)
                extra += clip_windows(kp_d, present_d, t_d)
                extra += clip_windows(mirror(kp_d, float(data["width"])), present_d, t_d)
            for window in windows + extra:
                window["label"] = window_label(record, window, after_fall)
            record["clip_class"] = FOLDER_TO_CLASS[record["visionai_label"]]
            record["windows"] = windows
            record["augmented_windows"] = extra
            record["_eval_view"] = (kp, present, t)
            record.setdefault("trainable", record.get("split") in ("train", "val", "test"))
            clips.append(record)
    return clips, missing


LYING_DOWN = ("sleeping",)


def lying_down(record: dict, window: dict) -> bool:
    """Whether the window's centre is inside a deliberate lie-down segment (GMDCSA-24 "sleeping")."""
    mid = (window["start_s"] + window["end_s"]) / 2
    return any(s["label"] in LYING_DOWN and s["start_s"] <= mid <= s["end_s"] for s in record.get("segments") or [])


def sample_weights(clips: list[dict], augment: bool, lying_weight: float) -> np.ndarray:
    """Per-window weights in ``stack`` order: lying down on purpose is the fall's hardest look-alike."""
    weights = []
    for clip in clips:
        for window in clip["windows"] + (clip["augmented_windows"] if augment else []):
            if window["label"] is not None:
                weights.append(lying_weight if window["label"] != "falling" and lying_down(clip, window) else 1.0)
    return np.array(weights, dtype=float)


def fit_model(kind: str, X: np.ndarray, y: np.ndarray, weights: np.ndarray | None = None):
    model = make_model(kind)
    if weights is None or np.all(weights == 1.0):
        return model.fit(X, y)
    if kind == "logreg":
        return model.fit(X, y, logisticregression__sample_weight=weights)
    return model.fit(X, y, sample_weight=weights)


def stack(clips: list[dict], augment: bool = False) -> tuple[np.ndarray, np.ndarray]:
    X, y = [], []
    for clip in clips:
        for window in clip["windows"] + (clip["augmented_windows"] if augment else []):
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


def score_clips(model, clips: list[dict], targets=DANGER) -> list[dict]:
    rows = []
    for clip in clips:
        proba = full_proba(model, np.stack([w["features"] for w in clip["windows"]]))
        top = proba.mean(axis=0).argmax()
        rows.append({"sample_id": clip["sample_id"], "source": clip["source"], "split": clip["split"],
                     "clip_class": clip["clip_class"], "source_label": clip.get("source_label"),
                     "predicted_class": CLASSES[top],
                     **{f"{name}_score": float(proba[:, CLASSES.index(name)].max()) for name in targets}})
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


def choose_threshold(rows: list[dict], name: str, max_false_positive_rate: float | None = None) -> float:
    """Highest-F1 clip threshold on validation; ties go to the higher (fewer alarms) one."""
    if max_false_positive_rate is not None:
        if not 0 <= max_false_positive_rate < 1:
            raise ValueError("invalid false-positive budget")
        if not any(r["clip_class"] == name for r in rows) or not any(r["clip_class"] != name for r in rows):
            raise ValueError(f"validation needs positives and negatives for {name}")
        # A conservative floor plus a frozen validation-only false-positive cap.
        candidates = np.r_[np.arange(0.80, 1.0, 0.005), 0.999, 0.9999, np.nextafter(1.0, 0.0)]
        qualified = []
        for threshold in candidates:
            metric = danger_metrics(rows, name, float(threshold))
            if metric["fp"] <= max_false_positive_rate * metric["negatives"]:
                qualified.append((metric["tp"], -metric["fp"], float(threshold)))
        if not qualified:
            raise ValueError(f"no validation threshold meets false-positive budget for {name}")
        return max(qualified)[2]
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


def out_of_fold(kind: str, clips: list[dict], folds: int, targets=DANGER) -> list[dict]:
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
        rows += score_clips(model, held, targets)
    return rows


def export_model(model, thresholds: dict, cadence: str) -> dict:
    """The fitted model as plain arrays: a scaled linear model or gradient-boosted trees."""
    head = {"schema": "visionai.action_model.v1", "classes": list(CLASSES), "danger_classes": list(thresholds),
            "model_classes": [int(c) for c in model.classes_], "features": FEATURES, "thresholds": thresholds,
            "cadence": cadence,
            "window": {"seconds": WINDOW_S, "stride_s": STRIDE_S, "min_samples": MIN_SAMPLES, "min_span_s": MIN_SPAN_S}}
    if hasattr(model, "named_steps"):
        scaler, linear = model.named_steps["standardscaler"], model.named_steps["logisticregression"]
        return {**head, "kind": "logreg", "mean": scaler.mean_.tolist(), "scale": scaler.scale_.tolist(),
                "coef": linear.coef_.tolist(), "intercept": linear.intercept_.tolist()}
    trees = []
    for per_iteration in model._predictors:
        for k, predictor in enumerate(per_iteration):
            nodes = predictor.nodes
            if nodes["is_categorical"].any():
                raise ValueError("categorical splits are not exported")
            leaf = nodes["is_leaf"].astype(bool)
            trees.append({"k": k, "f": np.where(leaf, -1, nodes["feature_idx"]).astype(int).tolist(),
                          "t": np.where(leaf, 0.0, nodes["num_threshold"]).tolist(),
                          "l": nodes["left"].astype(int).tolist(), "r": nodes["right"].astype(int).tolist(),
                          "v": np.where(leaf, nodes["value"], 0.0).tolist()})
    return {**head, "kind": "hgb", "baseline": np.asarray(model._baseline_prediction).ravel().tolist(),
            "trees": trees}


def _softmax(z: np.ndarray) -> np.ndarray:
    z = z - z.max(axis=1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=1, keepdims=True)


def exported_proba(exported: dict, X: np.ndarray) -> np.ndarray:
    """Exactly what lib/ai/action-model.ts computes, in numpy, for the export check."""
    if exported["kind"] == "logreg":
        z = ((X - np.array(exported["mean"])) / np.array(exported["scale"])) @ np.array(exported["coef"]).T
        z = z + np.array(exported["intercept"])
        sub = _softmax(z) if z.shape[1] > 1 else np.hstack([1 - 1 / (1 + np.exp(-z)), 1 / (1 + np.exp(-z))])
    else:
        raw = np.tile(np.array(exported["baseline"]), (len(X), 1))
        for tree in exported["trees"]:
            for row, x in enumerate(X):
                node = 0
                while tree["f"][node] >= 0:
                    node = tree["l"][node] if x[tree["f"][node]] <= tree["t"][node] else tree["r"][node]
                raw[row, tree["k"]] += tree["v"][node]
        sub = _softmax(raw) if raw.shape[1] > 1 else np.hstack([1 - 1 / (1 + np.exp(-raw)), 1 / (1 + np.exp(-raw))])
    proba = np.zeros((len(X), len(CLASSES)))
    proba[:, exported["model_classes"]] = sub
    return proba


def write_fixture(path: Path, model, clips: list[dict], per_class: int = 2) -> None:
    """A few test windows: raw skeletons, the features they give and the model's answer."""
    from training.pose_action_features import window_spans

    chosen, taken = [], Counter()
    for clip in sorted(clips, key=lambda c: c["sample_id"]):
        if taken[clip["clip_class"]] >= per_class:
            continue
        kp, present, t = clip["_eval_view"]
        for lo, hi in window_spans(t):
            window = next((w for w in clip["windows"] if w["start_s"] == float(t[lo])), None)
            if window is None:
                continue
            chosen.append({"sample_id": clip["sample_id"], "clip_class": clip["clip_class"],
                           "kp": kp[lo:hi].tolist(), "present": present[lo:hi].astype(int).tolist(),
                           "t": t[lo:hi].tolist(), "features": window["features"].tolist(),
                           "proba": full_proba(model, window["features"][None])[0].tolist()})
            taken[clip["clip_class"]] += 1
            break
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"schema": "visionai.action_fixture.v1", "windows": chosen}), encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, action="append", required=True)
    parser.add_argument("--poses", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True, help="report directory")
    parser.add_argument("--checkpoint", type=Path, default=Path("training/checkpoints/pose_action_v1.pkl"))
    parser.add_argument("--folds", type=int, default=5)
    parser.add_argument("--models", default="logreg,hgb", help="comma-separated candidates; validation picks one")
    parser.add_argument("--cadence", choices=("native", "browser"), default="native")
    parser.add_argument("--draws", type=int, default=3, help="training draws per clip at browser cadence")
    parser.add_argument("--export", type=Path, help="write the chosen model as browser JSON")
    parser.add_argument("--fixture", type=Path, help="write TypeScript parity windows")
    parser.add_argument("--targets", default=",".join(DANGER), help="scored classes: fighting,falling,running")
    parser.add_argument("--max-false-positive-rate", type=float, help="validation-only false-positive cap, conservative score floor 0.80")
    parser.add_argument("--skip-oof", action="store_true", help="keep fixed train/val/test; omit auxiliary OOF refits")
    parser.add_argument("--collapse-normal", action="store_true", help="train target classes against one combined normal class")
    parser.add_argument("--label-after-fall", action="store_true",
                        help="train windows that start after the fall span as other_normal (down, not falling)")
    parser.add_argument("--lying-weight", type=float, default=1.0,
                        help="training weight of non-fall windows inside a deliberate lie-down segment")
    args = parser.parse_args(argv)
    targets = tuple(args.targets.split(","))
    if not targets or len(set(targets)) != len(targets) or any(n not in (*DANGER, "running") for n in targets):
        parser.error("unsupported or duplicate target classes")

    print(json.dumps({"phase": "features", "targets": targets}), flush=True)
    clips, missing = load_clips(args.manifest, args.poses, args.cadence, args.draws, args.skip_oof,
                                "other_normal" if args.label_after_fall else None)
    if args.collapse_normal:
        for clip in clips:
            for window in clip["windows"] + clip["augmented_windows"]:
                if window["label"] is not None and window["label"] not in targets:
                    window["label"] = "other_normal"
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
        print(json.dumps({"phase": "fit", "model": kind, "train_clips": len(by_split["train"])}), flush=True)
        X, y = stack(by_split["train"], augment=True)
        models[kind] = fit_model(kind, X, y, sample_weights(by_split["train"], True, args.lying_weight))
        val_rows = score_clips(models[kind], by_split["val"], targets)
        selection[kind] = {"val_windows": window_report(models[kind], by_split["val"]),
                           **{f"val_{n}_auroc": danger_metrics(val_rows, n, None)["auroc"] for n in targets}}
    # Validation decides the model: mean danger AUROC, then window macro F1.
    chosen = max(selection, key=lambda k: (np.mean([selection[k][f"val_{n}_auroc"] or 0 for n in targets]),
                                           selection[k]["val_windows"]["macro_f1"] or 0))
    model = models[chosen]
    val_rows = score_clips(model, by_split["val"], targets)
    thresholds = {n: choose_threshold(val_rows, n, args.max_false_positive_rate) for n in targets}
    print(json.dumps({"phase": "evaluation", "chosen": chosen, "thresholds": thresholds}), flush=True)
    test_rows = score_clips(model, by_split["test"], targets)
    bench_rows = score_clips(model, benchmark, targets)
    oof_rows = [] if args.skip_oof else out_of_fold(chosen, trainable, args.folds, targets)

    def per_source(rows):
        result = {}
        for source in sorted({r["source"] for r in rows}):
            subset = [r for r in rows if r["source"] == source]
            result[source] = {n: danger_metrics(subset, n, thresholds[n]) for n in targets}
        return result

    counts = {name: dict(Counter(c["clip_class"] for c in group)) for name, group in by_split.items()}
    counts["benchmark"] = dict(Counter(c["clip_class"] for c in benchmark))
    window_counts = {name: dict(Counter(CLASSES[i] for i in stack(group)[1])) for name, group in by_split.items()}
    report = {
        "status": "CANDIDATE_NOT_PROMOTED",
        "model": chosen,
        "cadence": args.cadence,
        "window": {"seconds": WINDOW_S, "stride_s": STRIDE_S, "min_samples": MIN_SAMPLES, "min_span_s": MIN_SPAN_S},
        "classes": list(CLASSES),
        "danger_classes": list(targets),
        "features": FEATURES,
        "clips": counts,
        "train_windows": window_counts,
        "skipped": dict(missing),
        "leakage_check": leakage["leakage_check"],
        "groups": leakage["groups"],
        "selection_on_val": selection,
        "thresholds_from_val": thresholds,
        "threshold_policy": {"max_false_positive_rate": args.max_false_positive_rate, "selected_on": "validation_only"},
        "collapse_normal": args.collapse_normal,
        "label_after_fall": args.label_after_fall,
        "lying_weight": args.lying_weight,
        "out_of_fold": {"folds": 0 if args.skip_oof else args.folds, "status": "NOT_RUN" if args.skip_oof else "SCORED",
                        **{n: danger_metrics(oof_rows, n, thresholds[n]) for n in targets},
                        "by_source": per_source(oof_rows)},
        "val": {n: danger_metrics(val_rows, n, thresholds[n]) for n in targets},
        "test": {**{n: danger_metrics(test_rows, n, thresholds[n]) for n in targets},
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
    if args.export:
        exported = export_model(model, thresholds, args.cadence)
        check = np.stack([w["features"] for c in by_split["test"] for w in c["windows"]])
        drift = float(np.abs(exported_proba(exported, check) - full_proba(model, check)).max())
        if drift > 1e-9:
            raise SystemExit(f"exported model disagrees with scikit-learn by {drift}")
        args.export.parent.mkdir(parents=True, exist_ok=True)
        text = json.dumps(exported, separators=(",", ":"))
        args.export.write_text(text, encoding="utf-8")
        report["export"] = {"path": str(args.export), "bytes": len(text.encode()),
                            "sha256": hashlib.sha256(text.encode()).hexdigest(), "max_drift_vs_sklearn": drift}
    if args.fixture:
        write_fixture(args.fixture, model, by_split["test"])
    (args.out / "pose-action-evaluation.json").write_text(json.dumps(report, indent=1), encoding="utf-8")
    print(json.dumps({"status": report["status"], "model": chosen, "thresholds": thresholds,
                      "oof": {n: report["out_of_fold"][n]["auroc"] for n in targets},
                      "test": {n: {k: report["test"][n].get(k) for k in ("auroc", "recall", "false_alarm_rate")} for n in targets},
                      "benchmark": {s: {n: v[n]["auroc"] for n in targets} for s, v in report["benchmark_only"].items()}},
                     indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
