"""Second rule family for falls behind furniture: "vanished and did not stand back up".

At 3 Hz the drop itself is usually not seen before the person disappears behind
the occluder (occlusion_exp.py: the drop-then-loss rule never fired). Rule:
a tall track (>= 75% of the tallest box of the last 4 s), not at the frame edge,
is lost; for W seconds no box of this person appears at standing height again
(a short box low down - only the head above the furniture - keeps the person
"down"); optionally the top edge moved down by >= pre_drop x height in the
second before. The event is raised at loss + W.
Frontier and operating point chosen on development (train) clips; frozen for
held-out (val) clips with and without occlusion. Run from the repo root.
"""
import importlib.util
import itertools
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
spec = importlib.util.spec_from_file_location("o", "training/experiments/fall_occlusion_20261126/occlusion_exp.py")
o = importlib.util.module_from_spec(spec)
spec.loader.exec_module(o)
from training import fall_box_candidate as fb  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS  # noqa: E402


def vanish_event(t, bx, width, params):
    wait, pre_drop, low_frac = params
    h = bx[:, 3] - bx[:, 1]
    vis = ~np.isnan(bx[:, 0])
    for j in range(len(t) - 1):
        if not vis[j] or vis[j + 1]:
            continue
        look = [k for k in range(j + 1) if t[j] - t[k] <= o.LOOK_S and vis[k]]
        href = max(max(h[k] for k in look), 1.0)
        if h[j] < 0.75 * href or bx[j, 0] < 0.03 * width or bx[j, 2] > 0.97 * width:
            continue
        before = [k for k in look if 0 < t[j] - t[k] <= 1.0]
        if pre_drop > 0 and not any((bx[j, 1] - bx[k, 1]) / href >= pre_drop for k in before):
            continue
        cx, w = (bx[j, 0] + bx[j, 2]) / 2, bx[j, 2] - bx[j, 0]
        later = [k for k in range(j + 1, len(t)) if t[k] - t[j] <= wait]
        if not later or t[-1] - t[j] < wait - 1e-6:
            continue
        stood = any(vis[k] and abs((bx[k, 0] + bx[k, 2]) / 2 - cx) <= 1.5 * w and bx[k, 1] < bx[j, 1] + low_frac * href for k in later)
        if not stood:
            return t[j] + wait
    return None


GRID = list(itertools.product((1.5, 2.0, 2.5), (0.0, 0.05, 0.1, 0.2), (0.3, 0.5, 2.0)))


def main():
    rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/occluded.jsonl").read_text().splitlines()]
    data = []
    for r in rows:
        got = o.load(r["sample_id"], o.POSES_OCC, o.BOXES_OCC)
        if got is None:
            continue
        kp, present, t, boxes = got
        width = float(np.load(o.POSES_OCC / f"{r['sample_id']}.npz")["width"])
        data.append({"id": r["sample_id"], "split": r["split"], "level": r["occlusion"]["level"], "width": width,
                     "fall": FOLDER_TO_CLASS[r["visionai_label"]] == "falling", "cls": o.class_of(r), "onset": fb.onset_of(r),
                     "t": t, "trk": o.track(boxes, t, False), "trk_reloc": o.track(boxes, t, True)})
    plain = []
    for name in ("caucafall", "gmdcsa24"):
        for line in Path(f"behavior-dataset/manifests-sealed/{name}.jsonl").read_text().splitlines():
            r = json.loads(line)
            if r["split"] != "val":
                continue
            got = o.load(r["sample_id"], fb.POSES, fb.BOXES)
            if got is None:
                continue
            kp, present, t, boxes = got
            width = float(np.load(fb.POSES / f"{r['sample_id']}.npz")["width"])
            trk = o.track(boxes, t, False)
            plain.append({"id": r["sample_id"], "split": "val", "level": "none", "width": width,
                          "fall": FOLDER_TO_CLASS[r["visionai_label"]] == "falling", "cls": o.class_of(r),
                          "onset": fb.onset_of(r), "t": t, "trk": trk, "trk_reloc": trk})

    def outcome(c, ev):
        if ev is None:
            return "none"
        if not c["fall"]:
            return "alarm"
        return "early" if ev < c["onset"] - 0.5 else "timely" if ev <= c["onset"] + 3.0 else "late"

    def score(clips, key, params):
        outs = [outcome(c, vanish_event(c["t"], c[key], c["width"], params)) for c in clips]
        return {"timely": sum(x == "timely" for x in outs), "late": sum(x == "late" for x in outs), "early": sum(x == "early" for x in outs),
                "falls": sum(c["fall"] for c in clips), "alarms": sum(x == "alarm" for x in outs), "negatives": sum(not c["fall"] for c in clips)}

    dev = [c for c in data if c["split"] == "train"]
    result = {}
    for key in ("trk", "trk_reloc"):
        frontier = []
        for params in GRID:
            s = score(dev, key, params)
            frontier.append({"params": params, **s})
        # Operating point: most timely falls with development false+early alarms <= 5% of negatives.
        ok = [f for f in frontier if f["alarms"] + f["early"] <= 0.05 * f["negatives"]]
        point = max(ok, key=lambda f: (f["timely"], -f["alarms"])) if ok else None
        held = {}
        if point:
            for level, clips in (("occ45", [c for c in data if c["split"] == "val" and c["level"] == "occ45"]),
                                 ("occ60", [c for c in data if c["split"] == "val" and c["level"] == "occ60"]),
                                 ("unoccluded", plain)):
                by = defaultdict(lambda: defaultdict(int))
                for c in clips:
                    out = outcome(c, vanish_event(c["t"], c[key], c["width"], point["params"]))
                    k = f"{'fall' if c['fall'] else 'not fall'}:{c['cls']}"
                    by[k]["n"] += 1
                    by[k][out] += 1
                held[level] = {"total": score(clips, key, point["params"]), "by_class": {k: dict(v) for k, v in sorted(by.items())}}
        best_frontier = sorted(frontier, key=lambda f: (f["alarms"] + f["early"], -f["timely"]))
        result[key] = {"operating_point_dev": point, "held_out": held,
                       "dev_frontier": [f for f in best_frontier if f["timely"] == max(g["timely"] for g in best_frontier if g["alarms"] + g["early"] <= f["alarms"] + f["early"])][:12]}
        print(key, "dev point", point and {k: point[k] for k in ("params", "timely", "falls", "alarms", "negatives")})
        for level, v in held.items():
            print("   held", level, v["total"])
    Path(sys.argv[1]).write_text(json.dumps(result, indent=1, default=list)) if len(sys.argv) > 1 else None


if __name__ == "__main__":
    main()
