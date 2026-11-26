"""Validation-only: do descent-trajectory features help candidate v2?

Same windows, cadence, model and lie-down weighting as training/fall_box_candidate.py.
Variants (env VARIANT):
  v2        - v2 features (reproduces the locked validation numbers)
  v2+desc   - plus the 14 descent features of descent_exp.py, computed per person
              on the skeleton samples of the last 4 s up to the window end
  v2+desc+fig - plus figshare 28596332 (CC BY 4.0) clips as extra training rows
              (falls ACT1-11; controlled descents ACT16/18/19 and ACT20 reversed;
              no detector boxes there, so their box features are absent)
Threshold: smallest one leaving <= 2% of the 325 validation non-fall clips with
a fall event. Reports validation per class. WanFall and every test set are untouched.
Run from the repo root: VARIANT=... python training/experiments/fall_descent_20261126/v3_exp.py OUT.json
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
from training.fall_box_candidate import BOXES, POSES, assign_boxes, box_features, onset_of, records  # noqa: E402
from training.pose_action_features import FEATURES, browser_cadence, mirror, window_features, window_spans  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS, _rng, lying_down, window_label  # noqa: E402

spec = importlib.util.spec_from_file_location("dx", "training/experiments/fall_descent_20261126/descent_exp.py")
dx = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dx)
VARIANT = os.environ.get("VARIANT", "v2+desc")
DESC_LOOK_S = 4.0
ND = len(dx.NAMES)


def desc_for(kp_slot, present_slot, t, hi):
    lo = int(np.searchsorted(t, t[hi - 1] - DESC_LOOK_S, side="right"))
    ok = present_slot[lo:hi]
    if ok.sum() < 4:
        return np.zeros(ND + 1)
    f = dx.descent_features(kp_slot[lo:hi][ok].astype(np.float64), t[lo:hi][ok])
    return np.zeros(ND + 1) if f is None else np.concatenate([f, [1.0]])


def clip_rows(record, draw, flip=False, poses=POSES, boxes_dir=BOXES, reverse=False):
    p = poses / f"{record['sample_id']}.npz"
    q = boxes_dir / f"{record['sample_id']}.npz" if boxes_dir else None
    if not p.exists():
        return None
    d = np.load(p)
    t_all = d["t"].astype(np.float64)
    keep = browser_cadence(t_all, _rng(record["sample_id"], draw))
    kp, present, t = d["kp"][keep], d["present"][keep], t_all[keep]
    if reverse:
        kp, present, t = kp[::-1], present[::-1], (t[-1] - t)[::-1]
    boxes = np.load(q)["boxes"][keep] if q is not None and q.exists() and not reverse else None
    if flip:
        width = float(d["width"])
        kp = mirror(kp, width)
        if boxes is not None:
            boxes = boxes.copy()
            valid = boxes[..., 4] >= 0
            x1 = np.where(valid, width - boxes[..., 2], boxes[..., 0])
            x2 = np.where(valid, width - boxes[..., 0], boxes[..., 2])
            boxes[..., 0], boxes[..., 2] = x1, x2
    slots = [assign_boxes(kp, present, boxes, s) if boxes is not None else np.full((len(t), 4), np.nan) for s in range(kp.shape[1])]
    rows = []
    for lo, hi in window_spans(t):
        base = window_features(kp[lo:hi], present[lo:hi], t[lo:hi])
        span = {"start_s": float(t[lo]), "end_s": float(t[hi - 1])}
        for s, bx in enumerate(slots):
            bf = box_features(t, bx, lo, hi)
            if base is None and bf[-1] == 0:
                continue
            x = np.concatenate([base if base is not None else np.zeros(FEATURES), [float(base is not None)], bf])
            if VARIANT != "v2":
                x = np.concatenate([x, desc_for(kp[:, s], present[:, s], t, hi)])
            rows.append((x, window_label(record, span, None), lying_down(record, span), s, span["end_s"]))
    return rows


def class_of(r):
    src = r["source"]
    if src.startswith("sphar"):
        return f"{src}:{r.get('source_label')}"
    if src == "gmdcsa24":
        labels = {s["label"] for s in r.get("segments") or []}
        if r["visionai_label"] == "falling":
            return "gmdcsa24:fall"
        if "sleeping" in labels:
            return "gmdcsa24:lie-down/up (bed)"
        if "exercising" in labels:
            return "gmdcsa24:exercise"
        return "gmdcsa24:other ADL"
    return f"{src}:{r.get('source_label')}"


def main() -> int:
    from sklearn.ensemble import HistGradientBoostingClassifier
    X, y, w = [], [], []
    for r in records(splits=("train",)):
        if r.get("trainable") is False:
            continue
        for draw in range(3):
            for flip in (False, True):
                for x, label, lying, slot, _ in clip_rows(r, draw, flip) or []:
                    if label is None or slot != 0:
                        continue
                    X.append(x); y.append(int(label == "falling")); w.append(5.0 if lying and label != "falling" else 1.0)
    n_base = len(y)
    if VARIANT == "v2+desc+fig":
        for line in (Path("behavior-dataset/manifests-sealed/figshare29.jsonl")).read_text().splitlines():
            r = json.loads(line)
            fall = r["visionai_label"] == "falling"
            if not fall and r["source_label"] not in dx.CONTROLLED:
                continue
            rec = {**r, "visionai_label": "falling" if fall else "normal"}
            for draw in range(2):
                rows = clip_rows(rec, draw, poses=dx.FIG, boxes_dir=None, reverse=r["source_label"] == "ACT20") or []
                for x, _, _, slot, _ in rows:
                    if slot != 0:
                        continue
                    # The whole clip is the event: falls positive, controlled descents negative (weighted like lie-downs).
                    X.append(x); y.append(int(fall)); w.append(1.0 if fall else 3.0)
    X, y, w = np.array(X), np.array(y), np.array(w)
    model = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, l2_regularization=1.0,
                                           class_weight="balanced", random_state=0).fit(X, y, sample_weight=w)
    clips = []
    for r in records(splits=("val",)):
        rows = clip_rows(r, 0) or []
        probs = model.predict_proba(np.array([x for x, *_ in rows]))[:, 1] if rows else np.zeros(0)
        clips.append({"id": r["sample_id"], "fall": FOLDER_TO_CLASS[r["visionai_label"]] == "falling", "cls": class_of(r),
                      "onset": onset_of(r), "w": [(float(p), float(e)) for p, (_, _, _, _, e) in zip(probs, rows, strict=True)]})
    neg = sorted((max((p for p, _ in c["w"]), default=0.0) for c in clips if not c["fall"]), reverse=True)
    th = neg[int(0.02 * len(neg))]
    by = defaultdict(lambda: {"n": 0, "flagged": 0, "timely": 0})
    for c in clips:
        hits = [e for p, e in c["w"] if p > th]
        ev = min(hits) if hits else None
        g = by[("fall " if c["fall"] else "not fall ") + c["cls"]]
        g["n"] += 1; g["flagged"] += ev is not None
        if c["fall"] and ev is not None and c["onset"] is not None and c["onset"] - 0.5 <= ev <= c["onset"] + 3:
            g["timely"] += 1
    falls = [c for c in clips if c["fall"]]
    caught = sum(any(p > th for p, _ in c["w"]) for c in falls)
    false = sum(any(p > th for p, _ in c["w"]) for c in clips if not c["fall"])
    out = {"variant": VARIANT, "train_rows": int(len(y)), "train_rows_base": n_base, "threshold": th,
           "falls": f"{caught}/{len(falls)}", "false": f"{false}/{len(neg)}",
           "by_class": {k: v for k, v in sorted(by.items())}}
    print(json.dumps({k: out[k] for k in ("variant", "train_rows", "threshold", "falls", "false")}), flush=True)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
