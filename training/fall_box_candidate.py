"""Independent fall candidate: skeleton + detector person-box features, research only.

Per tracked person and 3 s window: the action-shadow skeleton features
(pose_action_features.window_features), a skeleton-present flag, and 14
person-box features from the shipped COCO detector (box aspect, height
collapse against the last 6 s, top/bottom/centre drop within 1.5 s and its
speed, coverage). Gradient boosting, fall vs everything else, deliberate
lie-down windows weighted x5, trained on own-track windows of 3 cadence draws
plus mirrored copies. A fall event is the first window of a track whose
P(fall) exceeds the threshold locked on validation.

    python -m training.fall_box_candidate train  --out work/fall-box   # train + lock threshold on validation
    python -m training.fall_box_candidate evaluate --out work/fall-box --manifest M.jsonl --split test

Validation-only numbers and the pre-registered test protocol:
reports/fall-box-protocol-20261126.md. Not in the runtime.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import pickle
from collections import defaultdict
from pathlib import Path

import numpy as np

from training.pose_action_features import FEATURES, browser_cadence, mirror, window_features, window_spans
from training.train_pose_action import FOLDER_TO_CLASS, _rng, lying_down, window_label

POSES = Path("datasets/prepared/pose-actions/poses-3hz")
BOXES = Path("datasets/prepared/pose-actions/boxes-3hz")
SEALED = Path("behavior-dataset/manifests-sealed")
TRAIN_SOURCES = ("sphar", "gmdcsa24", "caucafall", "running-posture", "shreeya")
LOOKBACK_S = 6.0
BOX_FEATURES = 14
FALSE_CLIP_CAP = 0.02
TIMELY_BEFORE_S, TIMELY_AFTER_S = 0.5, 3.0


def _iou(a, b) -> float:
    x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    return inter / max(1e-6, (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)


def assign_boxes(kp: np.ndarray, present: np.ndarray, boxes: np.ndarray, slot: int) -> np.ndarray:
    """[N, 4] detector box for one person slot: best overlap with the skeleton,
    or with the previous box when the skeleton is missing (nan when none)."""
    out = np.full((len(kp), 4), np.nan)
    prev = None
    for i in range(len(kp)):
        cands = [b[:4] for b in boxes[i] if b[4] >= 0]
        if not cands:
            continue
        best = None
        if present[i, slot]:
            vis = kp[i, slot, :, 2] >= 0.3
            if vis.sum() >= 4:
                xs, ys = kp[i, slot, vis, 0], kp[i, slot, vis, 1]
                score, b = max(((_iou((xs.min(), ys.min(), xs.max(), ys.max()), c), c) for c in cands), key=lambda x: x[0])
                if score >= 0.1:
                    best = b
        if best is None and prev is not None:
            score, b = max(((_iou(prev, c), c) for c in cands), key=lambda x: x[0])
            if score >= 0.3:
                best = b
        if best is not None:
            out[i] = best
            prev = best
    return out


def box_features(t: np.ndarray, bx: np.ndarray, lo: int, hi: int) -> np.ndarray:
    end_t = t[hi - 1]
    look = [i for i in range(hi) if t[i] > end_t - LOOKBACK_S and not np.isnan(bx[i, 0])]
    win = [i for i in range(lo, hi) if not np.isnan(bx[i, 0])]
    if len(win) < 2 or not look:
        return np.zeros(BOX_FEATURES)
    h = bx[:, 3] - bx[:, 1]
    w = np.maximum(bx[:, 2] - bx[:, 0], 1.0)
    hmax, wmax = max(float(np.nanmax(h[look])), 1.0), max(float(np.nanmax(w[look])), 1.0)
    asp = np.log(np.maximum(h, 1.0) / w)
    last = win[-1]
    top = bottom = centre = speed = 0.0
    for a in look:
        for b in look:
            dt = t[b] - t[a]
            if 0 < dt <= 1.5 and b >= lo:
                td = (bx[b, 1] - bx[a, 1]) / hmax
                top, speed = max(top, td), max(speed, td / dt)
                bottom = max(bottom, (bx[b, 3] - bx[a, 3]) / hmax)
                centre = max(centre, ((bx[b, 1] + bx[b, 3]) - (bx[a, 1] + bx[a, 3])) / 2 / hmax)
    return np.array([
        asp[last], min(asp[i] for i in win), asp[last] - asp[look[0]], max(asp[i] for i in look) - asp[last],
        h[last] / hmax, min(h[i] for i in win) / hmax, w[last] / wmax,
        top, bottom, centre, min(speed, 5.0), len(win) / max(1, hi - lo), float(t[last] - t[look[0]]), 1.0,
    ])


def clip_windows(record: dict, draw: int, flip: bool = False, poses: Path = POSES, boxes_dir: Path = BOXES):
    """Rows (features, label, lying, slot, end_s) of every window and slot, or None without data."""
    p, q = poses / f"{record['sample_id']}.npz", boxes_dir / f"{record['sample_id']}.npz"
    if not (p.exists() and q.exists()):
        return None
    d, e = np.load(p), np.load(q)
    keep = browser_cadence(d["t"].astype(np.float64), _rng(record["sample_id"], draw))
    kp, present, t, boxes = d["kp"][keep], d["present"][keep], d["t"].astype(np.float64)[keep], e["boxes"][keep]
    if flip:
        width = float(d["width"])
        kp = mirror(kp, width)
        boxes = boxes.copy()
        valid = boxes[..., 4] >= 0
        x1 = np.where(valid, width - boxes[..., 2], boxes[..., 0])
        x2 = np.where(valid, width - boxes[..., 0], boxes[..., 2])
        boxes[..., 0], boxes[..., 2] = x1, x2
    slots = [assign_boxes(kp, present, boxes, s) for s in range(kp.shape[1])]
    rows = []
    for lo, hi in window_spans(t):
        base = window_features(kp[lo:hi], present[lo:hi], t[lo:hi])
        span = {"start_s": float(t[lo]), "end_s": float(t[hi - 1])}
        for s, bx in enumerate(slots):
            bf = box_features(t, bx, lo, hi)
            if base is None and bf[-1] == 0:
                continue
            x = np.concatenate([base if base is not None else np.zeros(FEATURES), [float(base is not None)], bf])
            rows.append((x, window_label(record, span, None), lying_down(record, span), s, span["end_s"]))
    return rows


def records(sources=TRAIN_SOURCES, splits=("train", "val"), manifests=None):
    paths = manifests or [SEALED / f"{n}.jsonl" for n in sources]
    for path in paths:
        for line in Path(path).read_text(encoding="utf-8").splitlines():
            if line.strip():
                r = json.loads(line)
                if r.get("split") in splits and r["visionai_label"] in FOLDER_TO_CLASS:
                    yield r


def onset_of(record: dict):
    seg = next((s for s in record.get("segments") or [] if s["label"] == "falling"), None)
    return record.get("first_fall_s") if record.get("first_fall_s") is not None else (seg["start_s"] if seg else None)


def score_clips(model, recs, poses=POSES, boxes_dir=BOXES):
    """Per clip: truth, max P, first event time per threshold (computed later)."""
    out = []
    for r in recs:
        rows = clip_windows(r, 0, poses=poses, boxes_dir=boxes_dir) or []
        probs = model.predict_proba(np.array([x for x, *_ in rows]))[:, 1] if rows else np.zeros(0)
        out.append({"sample_id": r["sample_id"], "source": r["source"], "truth": FOLDER_TO_CLASS[r["visionai_label"]],
                    "source_label": r.get("source_label"), "view": r.get("camera_view"), "person": r.get("person_id"),
                    "onset_s": onset_of(r),
                    "windows": [(float(p), float(end), int(slot)) for p, (_, _, _, slot, end) in zip(probs, rows, strict=True)]})
    return out


def metrics(clips, threshold: float) -> dict:
    def summarise(group):
        falls = [c for c in group if c["truth"] == "falling"]
        neg = [c for c in group if c["truth"] != "falling"]
        def first_event(c):
            ts = [end for p, end, _ in c["windows"] if p > threshold]
            return min(ts) if ts else None
        caught = [c for c in falls if first_event(c) is not None]
        timed = [c for c in falls if c["onset_s"] is not None]
        timely = [c for c in timed if first_event(c) is not None
                  and c["onset_s"] - TIMELY_BEFORE_S <= first_event(c) <= c["onset_s"] + TIMELY_AFTER_S]
        early = [c for c in timed if first_event(c) is not None and first_event(c) < c["onset_s"] - TIMELY_BEFORE_S]
        false = [c for c in neg if first_event(c) is not None]
        return {"fall_clips": len(falls), "caught": len(caught), "recall": round(len(caught) / len(falls), 4) if falls else None,
                "falls_with_onset": len(timed), "timely_3s": len(timely), "timely_rate": round(len(timely) / len(timed), 4) if timed else None,
                "early": len(early), "negative_clips": len(neg), "false_clips": len(false),
                "false_rate": round(len(false) / len(neg), 4) if neg else None,
                "false_ids": [c["sample_id"] for c in false]}
    by = defaultdict(list)
    for c in clips:
        by[f"source:{c['source']}"].append(c)
        if c.get("view"):
            by[f"view:{c['view']}"].append(c)
        if c.get("person") and c["source"] == "ubsuitfall":
            by[f"person:{c['person']}"].append(c)
        if c.get("source_label"):
            by[f"{'fall' if c['truth'] == 'falling' else 'negative'}:{c['source']}:{c['source_label']}"].append(c)
        if c.get("view") and c.get("source_label"):
            by[f"view-activity:{c['view']}:{c['source_label']}"].append(c)
    per_clip = []
    for c in clips:
        hits = [end for p, end, _ in c["windows"] if p > threshold]
        per_clip.append({"sample_id": c["sample_id"], "truth": c["truth"], "activity": c.get("source_label"), "view": c.get("view"),
                         "onset_s": c["onset_s"], "first_event_s": min(hits) if hits else None,
                         "max_p": round(max((p for p, _, _ in c["windows"]), default=0.0), 4), "windows": len(c["windows"])})
    return {"threshold": threshold, "overall": summarise(clips), "by": {k: summarise(v) for k, v in sorted(by.items())},
            "clips": per_clip}


def train(args) -> int:
    from sklearn.ensemble import HistGradientBoostingClassifier
    X, y, w = [], [], []
    for r in records(splits=("train",)):
        if r.get("trainable") is False:
            continue
        for draw in range(3):
            for flip in (False, True):
                for x, label, lying, slot, _ in clip_windows(r, draw, flip) or []:
                    if label is None or slot != 0:
                        continue
                    X.append(x); y.append(1 if label == "falling" else 0); w.append(5.0 if lying and label != "falling" else 1.0)
    X, y, w = np.array(X), np.array(y), np.array(w)
    model = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, l2_regularization=1.0,
                                           class_weight="balanced", random_state=0).fit(X, y, sample_weight=w)
    val = score_clips(model, records(splits=("val",)))
    negatives = sorted((max((p for p, _, _ in c["windows"]), default=0.0) for c in val if c["truth"] != "falling"), reverse=True)
    # Lock: the smallest threshold leaving at most 2% of all validation non-fall clips above it.
    threshold = float(negatives[int(FALSE_CLIP_CAP * len(negatives))])
    args.out.mkdir(parents=True, exist_ok=True)
    payload = pickle.dumps(model)
    (args.out / "model.pkl").write_bytes(payload)
    lock = {"threshold": threshold, "rule": "first window with P(fall) > threshold", "train_windows": int(len(y)),
            "train_falls": int(y.sum()), "model_sha256": hashlib.sha256(payload).hexdigest(),
            "features": int(X.shape[1]), "false_clip_cap": FALSE_CLIP_CAP}
    (args.out / "lock.json").write_text(json.dumps(lock, indent=1))
    result = metrics(val, threshold)
    (args.out / "validation.json").write_text(json.dumps(result, indent=1))
    print(json.dumps({**lock, "validation": result["overall"]}, indent=1))
    return 0


def evaluate(args) -> int:
    lock = json.loads((args.out / "lock.json").read_text())
    payload = (args.out / "model.pkl").read_bytes()
    if hashlib.sha256(payload).hexdigest() != lock["model_sha256"]:
        raise SystemExit("model does not match the locked hash")
    model = pickle.loads(payload)
    clips = score_clips(model, records(splits=(args.split,), manifests=args.manifest), args.poses, args.boxes)
    result = metrics(clips, lock["threshold"])
    out = args.out / f"{args.split}-{args.name}.json"
    out.write_text(json.dumps({"lock": lock, **result}, indent=1))
    print(json.dumps(result["overall"], indent=1))
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("train", "evaluate"))
    parser.add_argument("--out", type=Path, default=Path("work/fall-box"))
    parser.add_argument("--manifest", type=Path, action="append")
    parser.add_argument("--split", default="test")
    parser.add_argument("--name", default="eval")
    parser.add_argument("--poses", type=Path, default=POSES)
    parser.add_argument("--boxes", type=Path, default=BOXES)
    args = parser.parse_args(argv)
    return train(args) if args.command == "train" else evaluate(args)


if __name__ == "__main__":
    raise SystemExit(main())
