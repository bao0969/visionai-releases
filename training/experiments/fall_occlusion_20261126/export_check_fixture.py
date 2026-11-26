"""Write tests/fixtures/out-of-sight-parity.json for lib/ai/out-of-sight-check.ts.

For held-out (val) occluded clips at 10 Hz: sample times, the single-person
track (occlusion_exp.track, no re-localisation), all detector boxes >= 0.35,
the frame width and the prompt time check_prompt_exp.prompt gives (wait 3 s).
"""
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
spec = importlib.util.spec_from_file_location("o", "training/experiments/fall_occlusion_20261126/occlusion_exp.py")
o = importlib.util.module_from_spec(spec)
spec.loader.exec_module(o)
spec = importlib.util.spec_from_file_location("c", "training/experiments/fall_occlusion_20261126/check_prompt_exp.py")
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)
from training.train_pose_action import FOLDER_TO_CLASS  # noqa: E402

WAIT = 3.0
rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/occluded.jsonl").read_text().splitlines()]
clips, prompted, quiet = [], 0, 0
for r in rows:
    if r["split"] != "val":
        continue
    e = np.load(c.B10 / f"{r['sample_id']}.npz")
    t, boxes = e["t"].astype(np.float64), e["boxes"]
    width = float(np.load(o.POSES_OCC / f"{r['sample_id']}.npz")["width"])
    trk = o.track(boxes, t, False)
    ev = c.prompt(t, trk, boxes, width, WAIT, False)
    ev_down = c.prompt(t, trk, boxes, width, WAIT, False, min_drop=0.10)
    fall = FOLDER_TO_CLASS[r["visionai_label"]] == "falling"
    # Every prompted clip, and an equal number of quiet ones (falls and non-falls).
    if ev is None and quiet >= 24:
        continue
    prompted += ev is not None
    quiet += ev is None
    clips.append({"id": r["sample_id"], "fall": fall, "width": width, "t": t.tolist(),
                  "track": [None if np.isnan(b[0]) else [float(x) for x in b] for b in trk],
                  "boxes": [[[float(x) for x in b] for b in frame if b[4] >= 0.35] for frame in boxes],
                  "prompt": None if ev is None else float(ev),
                  "prompt_going_down": None if ev_down is None else float(ev_down)})
Path("tests/fixtures/out-of-sight-parity.json").write_text(json.dumps({"wait_s": WAIT, "clips": clips}, separators=(",", ":")))
print(json.dumps({"clips": len(clips), "prompted": prompted, "quiet": quiet}))
