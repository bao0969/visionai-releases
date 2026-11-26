"""Export the locked fall candidate v2 (+ bed veto) for a TypeScript port, with a parity fixture.

Writes:
- reports/fall-box-20261126/model-trees.json: the HistGradientBoosting trees
  (per node: feature, threshold, missing-goes-left, left, right, leaf value),
  the baseline, the threshold and the veto lock. Research artefact: it is NOT
  under public/ and nothing in the app loads it.
- tests/fixtures/fall-box-parity.json: windows from validation and test clips
  with their raw inputs (per-sample skeletons and detector boxes), the Python
  features, P(fall) and descent features, for lib/ai/fall-box-candidate.test.ts.

Prediction = sigmoid(baseline + sum of leaf values); at a split, a missing
value goes to the side `missing_go_to_left` names, otherwise x <= threshold
goes left. The script checks this traversal against predict_proba before
writing.

    python -m training.export_fall_box_model
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import pickle
from pathlib import Path

import numpy as np

from training.fall_box_candidate import assign_boxes, box_features, records
from training.pose_action_features import FEATURES, browser_cadence, window_features, window_spans
from training.train_pose_action import _rng

LOCK = Path("reports/fall-box-20261126")
FIXTURE = Path("tests/fixtures/fall-box-parity.json")
FIXTURE_CLIPS = ("gmdcsa24.s4.adl.10", "gmdcsa24.s3.fall.04", "caucafall.S08.Kneel", "shreeya.standing.video_20260216_152309")


def load():
    lock = json.loads((LOCK / "lock.json").read_text())
    payload = (LOCK / "model.pkl").read_bytes()
    assert hashlib.sha256(payload).hexdigest() == lock["model_sha256"]
    return pickle.loads(payload), lock


def export_trees(model) -> dict:
    trees = []
    for predictors in model._predictors:
        nodes = predictors[0].nodes
        trees.append([[int(n["feature_idx"]), float(n["num_threshold"]), bool(n["missing_go_to_left"]),
                       int(n["left"]), int(n["right"]), bool(n["is_leaf"]), float(n["value"])] for n in nodes])
    baseline = float(np.ravel(model._baseline_prediction)[0])
    return {"format": "hgb-binary-v1", "node": ["feature", "threshold", "missing_left", "left", "right", "leaf", "value"],
            "baseline": baseline, "trees": trees, "features": int(model.n_features_in_)}


def predict(exported: dict, x: np.ndarray) -> float:
    raw = exported["baseline"]
    for tree in exported["trees"]:
        i = 0
        while not tree[i][5]:
            feature, threshold, missing_left, left, right = tree[i][:5]
            v = x[feature]
            i = (left if missing_left else right) if np.isnan(v) else (left if v <= threshold else right)
        raw += tree[i][6]
    return float(1.0 / (1.0 + np.exp(-raw)))


def main() -> int:
    model, lock = load()
    veto = json.loads(Path("reports/fall-lying-20261126/veto-lock.json").read_text())
    exported = export_trees(model)
    exported.update({"threshold": lock["threshold"], "model_sha256": lock["model_sha256"], "veto": veto})
    spec = importlib.util.spec_from_file_location("ly", "training/experiments/fall_lying_20261126/lying_exp.py")
    ly = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ly)
    windows = []
    worst = 0.0
    for r in records(splits=("train", "val")):
        if r["sample_id"] not in FIXTURE_CLIPS:
            continue
        d, e = np.load(f"datasets/prepared/pose-actions/poses-3hz/{r['sample_id']}.npz"), np.load(f"datasets/prepared/pose-actions/boxes-3hz/{r['sample_id']}.npz")
        keep = browser_cadence(d["t"].astype(np.float64), _rng(r["sample_id"], 0))
        kp, present, t, boxes = d["kp"][keep], d["present"][keep], d["t"].astype(np.float64)[keep], e["boxes"][keep]
        slots = [assign_boxes(kp, present, boxes, s) for s in range(kp.shape[1])]
        for lo, hi in window_spans(t):
            base = window_features(kp[lo:hi], present[lo:hi], t[lo:hi])
            for s, bx in enumerate(slots):
                bf = box_features(t, bx, lo, hi)
                if base is None and bf[-1] == 0:
                    continue
                x = np.concatenate([base if base is not None else np.zeros(FEATURES), [float(base is not None)], bf])
                p_sklearn = float(model.predict_proba(x[None])[0, 1])
                p_tree = predict(exported, x)
                worst = max(worst, abs(p_sklearn - p_tree))
                windows.append({"clip": r["sample_id"], "start": int(lo), "end": int(hi), "slot": s, "p": p_sklearn,
                                "box_features": bf.tolist(), "descent": ly.descent_features(t, bx, hi).tolist()})
        # Raw inputs once per clip: what the browser would hold.
        windows.append({"clip": r["sample_id"], "inputs": {
            "t": t.tolist(), "present": present.tolist(),
            "skeletons": kp.astype(np.float64).tolist(), "boxes": boxes.astype(np.float64).tolist()}})
    print(json.dumps({"trees": len(exported["trees"]), "max_abs_p_diff_traversal_vs_sklearn": worst, "fixture_windows": sum("p" in w for w in windows)}))
    if worst > 1e-9:
        raise SystemExit("tree traversal does not reproduce predict_proba")
    (LOCK / "model-trees.json").write_text(json.dumps(exported, separators=(",", ":")))
    FIXTURE.write_text(json.dumps({"note": "training/export_fall_box_model.py", "threshold": lock["threshold"], "windows": windows}, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
