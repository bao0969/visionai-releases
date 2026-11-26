"""Keep v2's box features away from occluded boxes (locked model, no retraining).

lower_visible(window, slot): in at least half of the window samples where the
slot has a skeleton, a knee or ankle (MediaPipe 25-28) has visibility >= 0.5.
Hips are not used: MediaPipe keeps hip visibility near 1.0 behind an occluder
(median 1.0 at occ45 vs knees 0.3, ankles 0.12; unoccluded knees 0.93, ankles 0.89).
  G0  v2 as locked
  G1  box features of a slot replaced by "no box" (zeros) when its lower body is
      not visible in the window (box height/aspect unknown)
  G2  a v2 event is dropped when the event slot's lower body is not visible in
      the event window
Held-out (val) clips: unoccluded, occ45, occ60. Falls within 3 s; alarms per class.
"""
import hashlib
import importlib.util
import json
import pickle
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
spec = importlib.util.spec_from_file_location("o", "training/experiments/fall_occlusion_20261126/occlusion_exp.py")
o = importlib.util.module_from_spec(spec)
spec.loader.exec_module(o)
from training import fall_box_candidate as fb  # noqa: E402
from training.pose_action_features import FEATURES, window_features, window_spans  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS  # noqa: E402

LOWER = [25, 26, 27, 28]


def first_event(model, lock, kp, present, t, boxes, gate):
    b = boxes.copy()
    b[b[..., 4] < o.HIGH] = -1.0
    slots = [fb.assign_boxes(kp, present, b, s) for s in range(kp.shape[1])]
    first = None
    for lo, hi in window_spans(t):
        base = window_features(kp[lo:hi], present[lo:hi], t[lo:hi])
        for s, bx in enumerate(slots):
            bf = fb.box_features(t, bx, lo, hi)
            if base is None and bf[-1] == 0:
                continue
            seen = present[lo:hi, s]
            lower = bool(seen.any()) and float((kp[lo:hi, s][seen][:, LOWER, 2] >= 0.5).any(axis=1).mean()) >= 0.5
            if gate == "G1" and not lower:
                bf = np.zeros_like(bf)
                if base is None:
                    continue
            x = np.concatenate([base if base is not None else np.zeros(FEATURES), [float(base is not None)], bf])
            if model.predict_proba(x[None])[0, 1] > lock["threshold"] and not (gate == "G2" and not lower):
                first = t[hi - 1] if first is None else min(first, t[hi - 1])
    return first


def main():
    lock = json.loads(Path("reports/fall-box-20261126/lock.json").read_text())
    payload = Path("reports/fall-box-20261126/model.pkl").read_bytes()
    assert hashlib.sha256(payload).hexdigest() == lock["model_sha256"]
    model = pickle.loads(payload)
    sets = {"unoccluded": [], "occ45": [], "occ60": []}
    for name in ("caucafall", "gmdcsa24"):
        for line in Path(f"behavior-dataset/manifests-sealed/{name}.jsonl").read_text().splitlines():
            r = json.loads(line)
            if r["split"] == "val":
                sets["unoccluded"].append((r, o.load(r["sample_id"], fb.POSES, fb.BOXES)))
    for line in Path("behavior-dataset/manifests-sealed/occluded.jsonl").read_text().splitlines():
        r = json.loads(line)
        if r["split"] == "val":
            sets[r["occlusion"]["level"]].append((r, o.load(r["sample_id"], o.POSES_OCC, o.BOXES_OCC)))
    out = {}
    for level, clips in sets.items():
        for gate in ("G0", "G1", "G2"):
            by = defaultdict(lambda: defaultdict(int))
            for r, got in clips:
                if got is None:
                    continue
                ev = first_event(model, lock, *got, gate)
                fall = FOLDER_TO_CLASS[r["visionai_label"]] == "falling"
                onset = fb.onset_of(r)
                res = "none" if ev is None else "alarm" if not fall else "early" if ev < onset - 0.5 else "timely" if ev <= onset + 3 else "late"
                for k in (f"{'fall' if fall else 'not fall'}:{o.class_of(r)}", "falls" if fall else "non-falls"):
                    by[k]["n"] += 1
                    by[k][res] += 1
            out[f"{level} {gate}"] = {k: dict(v) for k, v in sorted(by.items())}
            f, n = by["falls"], by["non-falls"]
            alarms = {k.split(":", 1)[1]: v["alarm"] for k, v in by.items() if k.startswith("not fall") and v.get("alarm")}
            print(f"{level:10s} {gate}  falls timely {f['timely']}/{f['n']} (late {f['late']}, early {f['early']})  alarms {n['alarm']}/{n['n']} {alarms}", flush=True)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
