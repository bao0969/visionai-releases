"""Write tests/fixtures/out-of-sight-parity.json for lib/ai/out-of-sight-check.ts.

Reference: lost_track.OutOfSight. Held-out (val) occluded clips at 10 Hz with the
single-person track (occlusion_exp.track) and detector boxes >= 0.35, scored with
the default options and with a permissive setting (no standing or drop evidence),
plus the three cases Codex reported on b5f6996 (camera gap, seated person,
back on the first sample after the deadline).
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
spec = importlib.util.spec_from_file_location("lt", "training/experiments/fall_occlusion_20261126/lost_track.py")
lt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lt)

SETTINGS = {"default": {}, "permissive": {"standing": "none", "min_drop_share": 0.0}}


def run(t, track, boxes, width, options):
    mon = lt.OutOfSight(width, **options)
    for i in range(len(t)):
        due = mon.push(float(t[i]), None if track[i] is None else list(track[i]), boxes[i])
        if due is not None:
            return float(due)
    return None


clips = []
rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/occluded.jsonl").read_text().splitlines()]
for r in rows:
    if r["split"] != "val":
        continue
    e = np.load(Path("datasets/prepared/pose-actions/boxes-10hz-occ") / f"{r['sample_id']}.npz")
    t, frames = e["t"].astype(np.float64), e["boxes"]
    width = float(np.load(o.POSES_OCC / f"{r['sample_id']}.npz")["width"])
    trk = o.track(frames, t, False)
    track = [None if np.isnan(b[0]) else [float(x) for x in b] for b in trk]
    boxes = [[[float(x) for x in b] for b in frame if b[4] >= 0.35] for frame in frames]
    expected = {k: run(t, track, boxes, width, v) for k, v in SETTINGS.items()}
    clips.append({"id": r["sample_id"], "width": width, "t": t.tolist(), "track": track, "boxes": boxes, "expected": expected})

# Codex's cases (frame width 640, a standing walker 80x300 at x=100..180 moving right).
def walker(t):
    x = 100 + 40 * t
    return [x, 50.0, x + 80, 350.0]

synthetic = []
# 1. Five standing samples 0..0.4 s, then the camera stalls until 12 s with nothing.
ts = [0.0, 0.1, 0.2, 0.3, 0.4, 12.0]
synthetic.append({"id": "camera gap", "t": ts, "track": [walker(x) for x in ts[:5]] + [None], "boxes": [[] for _ in ts]})
# 2. Seated from the start (box 90 wide, 180 tall, aspect 2.0, not moving), then gone.
ts = [i / 10 for i in range(60)]
synthetic.append({"id": "seated then gone", "t": ts, "track": [[200.0, 170.0 + (20 if x > 0.25 else 0), 290.0, 350.0 + (0 if x > 0.25 else 0)] if x <= 0.4 else None for x in ts],
                  "boxes": [[] for _ in ts]})
# 3. Standing walker drops and vanishes at 0.4 s, comes back on the first sample after the deadline (3.5 s).
ts = [i / 10 for i in range(0, 5)] + [3.5, 3.6, 3.7]
def fallen(x):
    b = walker(x)
    return [b[0], b[1] + (60 if x >= 0.4 else 0), b[2], b[3]]
synthetic.append({"id": "back after the deadline", "t": ts, "track": [fallen(x) for x in ts[:5]] + [walker(3.5), walker(3.6), walker(3.7)],
                  "boxes": [[] for _ in ts[:5]] + [[[*walker(x), 0.9]] for x in ts[5:]]})
for s in synthetic:
    s["width"] = 640.0
    s["expected"] = {k: run(s["t"], s["track"], s["boxes"], 640.0, v) for k, v in SETTINGS.items()}
# Keep every clip with a prompt in either setting, plus 30 quiet ones, to keep the fixture small.
prompted = [c for c in clips if any(v is not None for v in c["expected"].values())]
quiet = [c for c in clips if all(v is None for v in c["expected"].values())][:30]
clips = prompted + quiet + synthetic
Path("tests/fixtures/out-of-sight-parity.json").write_text(json.dumps({"settings": SETTINGS, "clips": clips}, separators=(",", ":")))
print(json.dumps({"clips": len(clips), **{k: sum(c["expected"][k] is not None for c in clips) for k in SETTINGS},
                  "synthetic": {s["id"]: s["expected"] for s in synthetic}}))
