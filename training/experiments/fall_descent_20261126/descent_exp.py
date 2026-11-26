"""Can the trajectory of a descent tell a fall from a controlled lowering?

Licensed data only; WanFall is never read here.
- Train / grouped CV: figshare 28596332 (CC BY 4.0, 29 subjects, 4 views).
  Falls ACT1-11 vs controlled descents: ACT16 sit on a stool, ACT18 pick up,
  ACT19 crouch to the floor, ACT20 reversed in time (lowering oneself to sit on
  the floor; synthetic, reported separately).
- External check, never trained on: CAUCAFall (CC BY 4.0: 5 fall classes vs
  sit down, kneel, pick up, hop, walk) and GMDCSA-24 (falls vs the 10 bed
  lie-downs), all 10 Hz poses.

The descent window is the 2 s with the largest hip drop (in torso lengths x3).
Features describe that window: drop, peak downward speed and acceleration of
hip and head, 10-90% descent time, torso rotation speed and final angle, knee
bend early in the descent, how far the hips leave the base of support, whether
a wrist goes down to support first, smoothness. Models: HGB on these features
vs a speed-only baseline; also on samples thinned to the browser's ~3 Hz.
Run from the repo root:  python training/experiments/fall_descent_20261126/descent_exp.py OUT.json
"""
from __future__ import annotations

import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
from training.pose_action_features import browser_cadence  # noqa: E402
from training.train_pose_action import _rng  # noqa: E402

FIG = Path("datasets/prepared/pose-actions/poses-10hz-figshare29")
P10 = Path("datasets/prepared/pose-actions/poses-10hz")
MAN = Path("behavior-dataset/manifests-sealed")
CONTROLLED = {"ACT16": "sit down on stool", "ACT18": "pick up object", "ACT19": "crouch to floor", "ACT20": "lower to floor (reversed get-up, synthetic)"}
WINDOW_S, MARGIN_S = 2.0, 0.5
NAMES = ["drop", "hip_vmax", "hip_amax", "head_vmax", "descent_s", "torso_wmax", "torso_final", "knee_early",
         "knee_min", "com_out_max", "wrist_first", "peakiness", "lateral_ratio", "head_below_hip"]


def joint(kp, i):
    xy, v = kp[:, i, :2], kp[:, i, 2]
    return np.where((v >= 0.3)[:, None], xy, np.nan)


def mid(a, b):
    return np.nanmean(np.stack([a, b]), axis=0)


def interp(t, x):
    """Fill gaps of a 1-D series by linear interpolation (nan when nothing is known)."""
    ok = ~np.isnan(x)
    return np.interp(t, t[ok], x[ok]) if ok.sum() >= 2 else np.full_like(t, np.nan)


def angle(a, b, c):
    ba, bc = a - b, c - b
    cos = np.sum(ba * bc, axis=1) / (np.linalg.norm(ba, axis=1) * np.linalg.norm(bc, axis=1) + 1e-9)
    return np.degrees(np.arccos(np.clip(cos, -1, 1)))


def descent_features(kp: np.ndarray, t: np.ndarray, reverse: bool = False):
    """kp [N, 33, 3] one person; returns (features, window) or None."""
    if reverse:
        kp, t = kp[::-1], (t[-1] - t)[::-1]
    if len(t) < 4:
        return None
    sh, hp = mid(joint(kp, 11), joint(kp, 12)), mid(joint(kp, 23), joint(kp, 24))
    torso = np.linalg.norm(sh - hp, axis=1)
    if np.all(np.isnan(torso)):
        return None
    scale = 3.0 * np.nanmax(torso)
    hy, hx = interp(t, hp[:, 1]), interp(t, hp[:, 0])
    ny = interp(t, joint(kp, 0)[:, 1])
    if np.isnan(hy).all():
        return None
    # The window [a, b] of <= WINDOW_S with the largest downward hip move.
    best, a0, b0 = -np.inf, 0, len(t) - 1
    for i in range(len(t)):
        for j in range(i + 1, len(t)):
            if t[j] - t[i] > WINDOW_S:
                break
            if hy[j] - hy[i] > best:
                best, a0, b0 = hy[j] - hy[i], i, j
    lo = int(np.searchsorted(t, t[a0] - MARGIN_S))
    hi = int(np.searchsorted(t, t[b0] + MARGIN_S, side="right"))
    w = slice(lo, hi)
    tw = t[w]
    dt = np.maximum(np.diff(tw), 1e-3)
    vy = np.diff(hy[w]) / dt / scale
    ay = np.diff(vy) / np.maximum(dt[1:], 1e-3) if len(vy) > 1 else np.zeros(1)
    nv = np.diff(ny[w]) / dt / scale if not np.isnan(ny[w]).all() else np.zeros(1)
    axis = sh[w] - hp[w]
    tilt = np.degrees(np.arctan2(np.abs(axis[:, 0]), -axis[:, 1]))  # 0 upright, 90 horizontal
    tilt = interp(tw, tilt)
    wt = np.abs(np.diff(tilt)) / dt if not np.isnan(tilt).all() else np.zeros(1)
    drop = (hy[b0] - hy[a0]) / scale
    # 10%-90% of the drop.
    seg = hy[a0:b0 + 1]
    rel = (seg - seg[0]) / max(seg[-1] - seg[0], 1e-6)
    t10 = t[a0 + int(np.argmax(rel >= 0.1))] if (rel >= 0.1).any() else t[a0]
    t90 = t[a0 + int(np.argmax(rel >= 0.9))] if (rel >= 0.9).any() else t[b0]
    i30 = a0 + int(np.argmax(rel >= 0.3)) if (rel >= 0.3).any() else a0
    knee = np.nanmin(np.stack([angle(joint(kp, 23), joint(kp, 25), joint(kp, 27)), angle(joint(kp, 24), joint(kp, 26), joint(kp, 28))]), axis=0)
    knee = interp(t, knee)
    ank = mid(joint(kp, 27), joint(kp, 28))
    ax_ = interp(t, ank[:, 0])
    first = slice(a0, a0 + max(1, int(0.6 * (b0 - a0 + 1))))
    com_out = np.nanmax(np.abs(hx[first] - ax_[first])) / scale if not np.isnan(ax_[first]).all() else 0.0
    kn = mid(joint(kp, 25), joint(kp, 26))[:, 1]
    wr = np.nanmax(np.stack([joint(kp, 15)[:, 1], joint(kp, 16)[:, 1]]), axis=0)
    i70 = a0 + int(np.argmax(rel >= 0.7)) if (rel >= 0.7).any() else b0
    support = np.any(wr[a0:i70 + 1] > kn[a0:i70 + 1])  # a wrist below knee height before the hips are 70% down
    speed = np.abs(vy)
    peakiness = float(speed.max() / (speed.mean() + 1e-6)) if len(speed) else 0.0
    lateral = abs(hx[b0] - hx[a0]) / scale / max(drop, 1e-3)
    head_below = float((ny[b0] - hy[b0]) / scale) if not np.isnan(ny[b0]) else 0.0
    f = [drop, np.nanmax(vy) if len(vy) else 0, np.nanmax(ay) if len(ay) else 0, np.nanmax(nv) if len(nv) else 0,
         t90 - t10, np.nanmax(wt) if len(wt) else 0, tilt[-1] if not np.isnan(tilt[-1]) else 0,
         knee[i30] if not np.isnan(knee[i30]) else 180, np.nanmin(knee[a0:b0 + 1]) if not np.isnan(knee[a0:b0 + 1]).all() else 180,
         com_out if np.isfinite(com_out) else 0, float(support), peakiness, lateral, head_below]
    return np.nan_to_num(np.array(f, dtype=float), nan=0.0, posinf=0.0, neginf=0.0)


def load(path: Path, thin: bool, sample_id: str):
    if not path.exists():
        return None
    d = np.load(path)
    present, kp, t = d["present"], d["kp"].astype(np.float64), d["t"].astype(np.float64)
    if thin:
        keep = browser_cadence(t, _rng(sample_id, 0))
        kp, present, t = kp[keep], present[keep], t[keep]
    slot = 0 if present[:, 0].sum() >= present[:, 1].sum() else 1
    ok = present[:, slot]
    return (kp[ok, slot], t[ok]) if ok.sum() >= 4 else None


def rows_for(manifest: str, root: Path, thin: bool, pick):
    out = []
    for line in (MAN / manifest).read_text().splitlines():
        r = json.loads(line)
        label = pick(r)
        if label is None:
            continue
        for reverse in ((False, True) if r.get("source_label") == "ACT20" else (False,)):
            got = load(root / f"{r['sample_id']}.npz", thin, r["sample_id"])
            f = descent_features(*got, reverse=reverse) if got else None
            name = (CONTROLLED.get(r.get("source_label"), r.get("source_label")) if not reverse else CONTROLLED["ACT20"])
            if r.get("source_label") == "ACT20" and not reverse:
                continue  # rising, not a descent
            out.append({"id": r["sample_id"], "fall": label, "cls": name, "view": r.get("camera_view"),
                        "person": r.get("person_id"), "x": f})
    return out


def fig_pick(r):
    if r["visionai_label"] == "falling":
        return True
    return False if r["source_label"] in CONTROLLED else None


def cauca_pick(r):
    return r["visionai_label"] == "falling" if r["split"] in ("train", "val") else None


def gmdcsa_pick(r):
    if r["split"] not in ("train", "val"):
        return None
    if r["visionai_label"] == "falling":
        return True
    lie = [s for s in r.get("segments") or [] if s["label"] == "sleeping"]
    first = min((s["start_s"] for s in r.get("segments") or []), default=0)
    # A lie-down transition: sleeping that starts after something else.
    return False if lie and lie[0]["start_s"] > first else None


def main() -> int:
    from sklearn.ensemble import HistGradientBoostingClassifier
    out = {}
    for thin in (False, True):
        tag = "3hz" if thin else "10hz"
        fig = [r for r in rows_for("figshare29.jsonl", FIG, thin, fig_pick) if r["x"] is not None]
        persons = sorted({r["person"] for r in fig})
        folds = {p: i % 5 for i, p in enumerate(persons)}
        X = np.array([r["x"] for r in fig]); y = np.array([r["fall"] for r in fig], int)
        res = {}
        for name, cols in (("speed only", [1]), ("trajectory", list(range(len(NAMES))))):
            scores = np.zeros(len(fig))
            for k in range(5):
                tr = np.array([folds[r["person"]] != k for r in fig]); te = ~tr
                m = HistGradientBoostingClassifier(max_iter=200, learning_rate=0.05, max_leaf_nodes=15, random_state=0)
                m.fit(X[tr][:, cols], y[tr]); scores[te] = m.predict_proba(X[te][:, cols])[:, 1]
            neg = np.sort(scores[y == 0])[::-1]
            th = neg[int(0.02 * len(neg))]
            auc = float(np.mean([(a > b) + 0.5 * (a == b) for a in scores[y == 1] for b in neg]))
            by = defaultdict(lambda: [0, 0])
            for r, s in zip(fig, scores, strict=True):
                for key in (f"{'fall' if r['fall'] else 'controlled'}:{r['cls']}", f"view:{r['view']}:{'fall' if r['fall'] else 'controlled'}"):
                    by[key][0] += 1; by[key][1] += int(s > th)
            res[name] = {"auroc": round(auc, 4), "threshold_at_2pct_controlled": round(float(th), 4),
                         "falls_caught": f"{int((scores[y == 1] > th).sum())}/{int(y.sum())}",
                         "controlled_flagged": f"{int((scores[y == 0] > th).sum())}/{int((y == 0).sum())}",
                         "by_class": {k: f"{v[1]}/{v[0]}" for k, v in sorted(by.items())}}
            # External: train on all figshare, apply the same threshold rule (2% of figshare controlled).
            m = HistGradientBoostingClassifier(max_iter=200, learning_rate=0.05, max_leaf_nodes=15, random_state=0).fit(X[:, cols], y)
            ext = {}
            for source, manifest, root, pick in (("caucafall", "caucafall.jsonl", P10, cauca_pick), ("gmdcsa24", "gmdcsa24.jsonl", P10, gmdcsa_pick)):
                rows = rows_for(manifest, root, thin, pick)
                cls = defaultdict(lambda: [0, 0])
                for r in rows:
                    s = float(m.predict_proba(r["x"][None][:, cols])[0, 1]) if r["x"] is not None else 0.0
                    key = f"{'fall' if r['fall'] else 'not fall'}:{r['cls'] if source == 'caucafall' else ('fall' if r['fall'] else 'bed lie-down')}"
                    cls[key][0] += 1; cls[key][1] += int(s > th)
                ext[source] = {k: f"{v[1]}/{v[0]} flagged as fall" for k, v in sorted(cls.items())}
            res[name]["external"] = ext
        imp = HistGradientBoostingClassifier(max_iter=200, learning_rate=0.05, max_leaf_nodes=15, random_state=0).fit(X, y)
        from sklearn.inspection import permutation_importance
        pi = permutation_importance(imp, X, y, n_repeats=5, random_state=0, scoring="roc_auc")
        res["feature_importance_auroc_drop"] = {n: round(float(v), 4) for n, v in sorted(zip(NAMES, pi.importances_mean, strict=True), key=lambda z: -z[1])}
        res["clips"] = {"falls": int(y.sum()), "controlled": int((y == 0).sum()), "subjects": len(persons)}
        out[tag] = res
        print(tag, json.dumps({k: {kk: v[kk] for kk in ("auroc", "falls_caught", "controlled_flagged")} for k, v in res.items() if isinstance(v, dict) and "auroc" in v}), flush=True)
    text = json.dumps(out, indent=1)
    Path(sys.argv[1]).write_text(text) if len(sys.argv) > 1 else print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
