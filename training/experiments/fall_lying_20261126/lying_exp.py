"""Validation-only: separate deliberate lying down from falls (2026-11-26).

Starts from candidate v2 (training/fall_box_candidate.py: skeleton + 14 box
features, HGB, lie-down x5) and adds, per tracked person, "where and how the
body went down" features relative to the tallest box of the last 10 s
(the person standing):

- floor_gap: highest body point now vs the standing feet line (lying on a bed
  or sofa stays high; a fall ends near the floor);
- bottom_rise: lowest body point now vs the standing feet line (legs lifted
  onto a bed);
- descent_s: time from the last box >= 80% of standing height to the first
  <= 50% after it (deliberate lowering is slower), and the share of that
  descent spent on a plateau (sitting/kneeling first);
- width growth, and the same at 6 s lookback.

Variants (env VARIANT): v2 (baseline), desc (v2 + descent features),
stretch (v2 + fall clips slowed x3 as non-fall), desc+stretch.
Prints clip AUROC, falls caught at <= 2% validation false clips with the
event rule of the candidate (any window above the threshold), and what
happens to the validation lie-down and exercise clips. Run from the repo root.
UB-SuitFall is never read here.
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np

sys.path.insert(0, ".")
from training.fall_box_candidate import BOXES, POSES, assign_boxes, box_features, records  # noqa: E402
from training.pose_action_features import FEATURES, browser_cadence, mirror, window_features, window_spans  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS, _rng, lying_down, window_label  # noqa: E402

VARIANT = os.environ.get("VARIANT", "desc")
STRETCH = float(os.environ.get("STRETCH", "3"))
REF_S = 10.0
DESC = 10
LIE_IDS = {"gmdcsa24.s3.adl.08", "gmdcsa24.s4.adl.10", "gmdcsa24.s4.adl.15", "gmdcsa24.s4.adl.16"}
EXERCISE_IDS = {"gmdcsa24.s3.adl.02", "gmdcsa24.s3.adl.05", "gmdcsa24.s3.adl.06", "gmdcsa24.s3.adl.07",
                "gmdcsa24.s4.adl.05", "gmdcsa24.s4.adl.06", "gmdcsa24.s4.adl.07"}


def descent_features(t: np.ndarray, bx: np.ndarray, hi: int) -> np.ndarray:
    end_t = t[hi - 1]
    idx = [i for i in range(hi) if t[i] > end_t - REF_S and not np.isnan(bx[i, 0])]
    if len(idx) < 2 or np.isnan(bx[hi - 1, 0]):
        return np.zeros(DESC)
    h = bx[:, 3] - bx[:, 1]
    ref = max(idx, key=lambda i: h[i])
    ref_h = max(h[ref], 1.0)
    now = hi - 1
    floor_gap = (bx[ref, 3] - bx[now, 1]) / ref_h
    bottom_rise = (bx[ref, 3] - bx[now, 3]) / ref_h
    after = [i for i in idx if i >= ref]
    up = [i for i in after if h[i] >= 0.8 * ref_h]
    last_up = up[-1] if up else ref
    down = [i for i in after if i > last_up and h[i] <= 0.5 * ref_h]
    if down:
        descent = float(t[down[0]] - t[last_up])
        span = [i for i in after if last_up <= i <= down[0]]
        steps = [(span[k], span[k + 1]) for k in range(len(span) - 1)]
        plateau = sum(t[b] - t[a] for a, b in steps if abs(h[b] - h[a]) / ref_h < 0.06 and h[a] < 0.8 * ref_h)
        plateau_share = plateau / max(descent, 1e-6)
    else:
        descent, plateau_share = REF_S, 0.0
    w = bx[:, 2] - bx[:, 0]
    width_growth = w[now] / max(w[ref], 1.0)
    low_for = sum(1 for i in after if h[i] <= 0.5 * ref_h) / max(1, len(after))
    return np.array([floor_gap, bottom_rise, min(descent, REF_S), float(bool(down)), plateau_share,
                     width_growth, h[now] / ref_h, low_for, float(t[now] - t[ref]), 1.0])


def stretched(t, kp, present, boxes, k):
    """Slow a clip down k times: resample keypoints and boxes on the original cadence grid."""
    t2 = t * k
    grid = np.arange(t2[0], t2[-1] + 1e-9, float(np.median(np.diff(t))) if len(t) > 1 else 1.0)
    j = np.clip(np.searchsorted(t2, grid, side="right") - 1, 0, len(t) - 2 if len(t) > 1 else 0)
    if len(t) < 2:
        return t, kp, present, boxes
    a = ((grid - t2[j]) / np.maximum(t2[j + 1] - t2[j], 1e-9))[:, None, None]
    kp2 = kp[j] * (1 - a[..., None]) + kp[j + 1] * a[..., None]
    pres2 = present[j] & present[j + 1]
    b0, b1 = boxes[j], boxes[j + 1]
    valid = (b0[..., 4] >= 0) & (b1[..., 4] >= 0)
    bx2 = np.where(valid[..., None], b0 * (1 - a) + b1 * a, -1.0)
    return grid, kp2, pres2, bx2


def clip_rows(record, draw, flip=False, stretch=None):
    p, q = POSES / f"{record['sample_id']}.npz", BOXES / f"{record['sample_id']}.npz"
    if not (p.exists() and q.exists()):
        return None
    d, e = np.load(p), np.load(q)
    t0 = d["t"].astype(np.float64)
    kp, present, boxes = d["kp"], d["present"], e["boxes"]
    if stretch:
        t0, kp, present, boxes = stretched(t0, kp, present, boxes, stretch)
    keep = browser_cadence(t0, _rng(record["sample_id"], draw))
    kp, present, t, boxes = kp[keep], present[keep], t0[keep], boxes[keep]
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
            x = np.concatenate([base if base is not None else np.zeros(FEATURES), [float(base is not None)], bf,
                                descent_features(t, bx, hi)])
            label = "not_fall" if stretch else window_label(record, span, None)
            rows.append((x, label, lying_down(record, span) or bool(stretch), s, span["end_s"]))
    return rows


def main() -> int:
    from sklearn.ensemble import HistGradientBoostingClassifier
    use_desc = "desc" in VARIANT or VARIANT == "all"
    use_stretch = "stretch" in VARIANT
    width = FEATURES + 1 + 14
    X, y, w = [], [], []
    for r in records(splits=("train",)):
        if r.get("trainable") is False:
            continue
        fall = FOLDER_TO_CLASS[r["visionai_label"]] == "falling"
        for draw in range(3):
            for flip in (False, True):
                for x, label, lying, slot, _ in clip_rows(r, draw, flip) or []:
                    if label is None or slot != 0:
                        continue
                    X.append(x); y.append(int(label == "falling")); w.append(5.0 if lying and label != "falling" else 1.0)
                if use_stretch and fall and draw == 0:
                    for x, _, _, slot, _ in clip_rows(r, draw, flip, stretch=STRETCH) or []:
                        if slot == 0:
                            X.append(x); y.append(0); w.append(2.0)
    X, y, w = np.array(X), np.array(y), np.array(w)
    cols = slice(None) if use_desc else slice(0, width)
    model = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, l2_regularization=1.0,
                                           class_weight="balanced", random_state=0).fit(X[:, cols], y, sample_weight=w)
    scores = []
    for r in records(splits=("val",)):
        rows = clip_rows(r, 0) or []
        s = float(model.predict_proba(np.array([x[cols] for x, *_ in rows]))[:, 1].max()) if rows else 0.0
        scores.append((r["sample_id"], FOLDER_TO_CLASS[r["visionai_label"]] == "falling", s))
    pos = [s for _, f, s in scores if f]
    neg = sorted((s for _, f, s in scores if not f), reverse=True)
    th = neg[int(0.02 * len(neg))]
    auc = np.mean([(a > b) + 0.5 * (a == b) for a in pos for b in neg])
    flagged = lambda ids: sum(s > th for i, _, s in scores if i in ids)  # noqa: E731
    false = [(i, round(s, 3)) for i, f, s in scores if not f and s > th]
    out = {"variant": VARIANT, "stretch": STRETCH if use_stretch else None, "train_windows": int(len(y)),
           "auroc": round(float(auc), 4), "threshold": round(float(th), 4),
           "falls_caught": f"{sum(s > th for s in pos)}/{len(pos)}", "false_clips": f"{len(false)}/{len(neg)}",
           "lie_down_clips_flagged": f"{flagged(LIE_IDS)}/{len(LIE_IDS)}",
           "exercise_clips_flagged": f"{flagged(EXERCISE_IDS)}/{len(EXERCISE_IDS)}", "false": false}
    by = {}
    for i, f, s in scores:
        src = i.split(".")[0]
        b = by.setdefault(src, [0, 0, 0, 0])
        b[0 if f else 2] += 1
        b[1 if f else 3] += int(s > th)
    out["by_source"] = {k: f"falls {v[1]}/{v[0]} false {v[3]}/{v[2]}" for k, v in sorted(by.items())}
    print(json.dumps(out, indent=1), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
