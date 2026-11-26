"""Validation-only: v2 (locked, 3 Hz) raises a candidate event; a descent-trajectory
check on 10 Hz poses of the seconds before it confirms or drops it.

The confirmer is trained on figshare 28596332 only (CC BY 4.0; falls vs
controlled descents, 10 Hz). On validation it sees the 10 Hz skeleton of the
event's person slot in [event - 4 s, event + 0.5 s]. Sweeps the confirmer's
cut and reports per class: falls kept, alarms removed. WanFall and the test sets
are untouched. Run from the repo root:
  python training/experiments/fall_descent_20261126/confirm_exp.py OUT.json
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import pickle
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
from training import fall_box_candidate as fb  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS  # noqa: E402

spec = importlib.util.spec_from_file_location("dx", "training/experiments/fall_descent_20261126/descent_exp.py")
dx = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dx)
spec = importlib.util.spec_from_file_location("v3", "training/experiments/fall_descent_20261126/v3_exp.py")
v3 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v3)


def main() -> int:
    from sklearn.ensemble import HistGradientBoostingClassifier
    lock = json.loads(Path("reports/fall-box-20261126/lock.json").read_text())
    payload = Path("reports/fall-box-20261126/model.pkl").read_bytes()
    assert hashlib.sha256(payload).hexdigest() == lock["model_sha256"]
    model = pickle.loads(payload)
    fig = [r for r in dx.rows_for("figshare29.jsonl", dx.FIG, False, dx.fig_pick) if r["x"] is not None]
    confirm = HistGradientBoostingClassifier(max_iter=200, learning_rate=0.05, max_leaf_nodes=15, random_state=0).fit(
        np.array([r["x"] for r in fig]), np.array([r["fall"] for r in fig], int))
    recs = list(fb.records(splits=("val",)))
    clips = fb.score_clips(model, recs)
    rows = []
    for r, c in zip(recs, clips, strict=True):
        hits = sorted((end, slot) for p, end, slot in c["windows"] if p > lock["threshold"])
        if not hits:
            rows.append({"r": r, "event": None, "p": None})
            continue
        end, slot = hits[0]
        path = dx.P10 / f"{r['sample_id']}.npz"
        p = None
        if path.exists():
            d = np.load(path)
            t = d["t"].astype(np.float64)
            sel = (t >= end - 4.0) & (t <= end + 0.5) & d["present"][:, slot]
            if sel.sum() >= 4:
                f = dx.descent_features(d["kp"][sel, slot].astype(np.float64), t[sel])
                p = float(confirm.predict_proba(f[None])[0, 1]) if f is not None else None
        rows.append({"r": r, "event": end, "p": p})
    out = {"no_confirm": None, "sweep": {}}
    for cut in (None, 0.05, 0.1, 0.2, 0.3, 0.5):
        by = defaultdict(lambda: [0, 0])
        for x in rows:
            r = x["r"]
            fired = x["event"] is not None and (cut is None or x["p"] is None or x["p"] >= cut)
            key = ("fall " if FOLDER_TO_CLASS[r["visionai_label"]] == "falling" else "not fall ") + v3.class_of(r)
            by[key][0] += 1; by[key][1] += int(fired)
        falls = sum(v[1] for k, v in by.items() if k.startswith("fall "))
        false = sum(v[1] for k, v in by.items() if k.startswith("not fall "))
        res = {"falls": f"{falls}/73", "false": f"{false}/325",
               "by_class": {k: f"{v[1]}/{v[0]}" for k, v in sorted(by.items()) if v[1] or k.startswith("fall ") or "lie" in k or "Kneel" in k or "exercise" in k}}
        out["sweep"]["none" if cut is None else str(cut)] = res
        print(cut, res["falls"], res["false"], flush=True)
    out["events"] = [{"id": x["r"]["sample_id"], "event": x["event"], "confirm_p": x["p"]} for x in rows if x["event"] is not None]
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
