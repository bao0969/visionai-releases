"""A soft "check on this person" prompt, not an alarm: a person who was standing
(>= 75% of the tallest box in 4 s), away from the frame edge, disappears
completely and no box at all (any height, score >= 0.35, or >= 0.15 near the
last place with re-localisation) appears within 1.5 widths of that place for N
seconds. Reported per class on held-out clips at 10 Hz boxes; any time
(not only within 3 s), plus the median time from fall onset to the prompt.
"""
import importlib.util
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

B10 = Path("datasets/prepared/pose-actions/boxes-10hz-occ")


def prompt(t, bx, boxes, width, wait, reloc, min_drop=0.0):
    h = bx[:, 3] - bx[:, 1]
    vis = ~np.isnan(bx[:, 0])
    for j in range(len(t) - 1):
        if not vis[j] or vis[j + 1]:
            continue
        look = [k for k in range(j + 1) if t[j] - t[k] <= 4.0 and vis[k]]
        href = max(h[k] for k in look)
        if h[j] < 0.75 * href or bx[j, 0] < 0.03 * width or bx[j, 2] > 0.97 * width:
            continue
        if t[-1] - t[j] < wait:
            continue
        # Optional "going down": the top edge moved down >= min_drop x standing height in the second before.
        if min_drop > 0 and not any(0 < t[j] - t[k] <= 1.0 and (bx[j, 1] - bx[k, 1]) / href >= min_drop for k in look):
            continue
        cx, w = (bx[j, 0] + bx[j, 2]) / 2, bx[j, 2] - bx[j, 0]
        floor = 0.15 if reloc else 0.35
        seen = any(b[4] >= floor and abs((b[0] + b[2]) / 2 - cx) <= 1.5 * w
                   for k in range(j + 1, len(t)) if t[k] - t[j] <= wait for b in boxes[k])
        if not seen:
            return t[j] + wait
    return None


def main():
    rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/occluded.jsonl").read_text().splitlines()]
    out = {}
    for wait in (3.0, 5.0):
        for reloc in (False, True):
            by = defaultdict(lambda: {"n": 0, "prompted": 0, "delays": []})
            for r in rows:
                if r["split"] != "val":
                    continue
                p = B10 / f"{r['sample_id']}.npz"
                e = np.load(p)
                t, boxes = e["t"].astype(np.float64), e["boxes"]
                pose = o.POSES_OCC / f"{r['sample_id']}.npz"
                width = float(np.load(pose)["width"]) if pose.exists() else 1e9
                ev = prompt(t, o.track(boxes, t, reloc), boxes, width, wait, reloc)
                fall = FOLDER_TO_CLASS[r["visionai_label"]] == "falling"
                key = f"{r['occlusion']['level']} {'fall' if fall else 'not fall'}:{o.class_of(r)}"
                by[key]["n"] += 1
                if ev is not None:
                    by[key]["prompted"] += 1
                    if fall and fb.onset_of(r) is not None:
                        by[key]["delays"].append(round(ev - fb.onset_of(r), 2))
            res = {k: {"prompted": f"{v['prompted']}/{v['n']}", "median_delay_s": float(np.median(v["delays"])) if v["delays"] else None}
                   for k, v in sorted(by.items())}
            out[f"wait {wait:g}s{' + reloc' if reloc else ''}"] = res
            print(f"== wait {wait:g}s reloc={reloc}")
            for k, v in res.items():
                print("  ", k, v["prompted"], "" if v["median_delay_s"] is None else f"median {v['median_delay_s']} s after onset")
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
