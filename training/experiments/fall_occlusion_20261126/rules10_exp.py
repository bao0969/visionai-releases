"""Falls behind furniture with person boxes at 10 Hz (detector every 100 ms).

Same two rule families as occlusion_exp.py (drop then loss) and vanish_exp.py
(vanished and did not stand back up, optional drop before), on boxes sampled at
10 Hz instead of the 3 Hz pose times. Development = train clips, held out = val
clips (occ45, occ60). Operating point: most timely development falls with
development alarms + early alarms <= 5% of development negatives. Reports the
held-out result per class.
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
spec = importlib.util.spec_from_file_location("v", "training/experiments/fall_occlusion_20261126/vanish_exp.py")
v = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
from training import fall_box_candidate as fb  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS  # noqa: E402

B10 = Path("datasets/prepared/pose-actions/boxes-10hz-occ")
RULES = {
    "drop-then-loss": (o.dtl_event, list(itertools.product((0.25, 0.35, 0.5), (0.5, 0.7, 1.0), (1.0, 1.5), (0.45, 0.6), (0.2, 0.3)))),
    "vanish": (None, list(itertools.product((1.0, 1.5, 2.0), (0.1, 0.15, 0.2, 0.3), (0.3, 0.5)))),
}


def main():
    rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/occluded.jsonl").read_text().splitlines()]
    data = []
    for r in rows:
        p = B10 / f"{r['sample_id']}.npz"
        if not p.exists():
            continue
        e = np.load(p)
        t, boxes = e["t"].astype(np.float64), e["boxes"]
        width = float(np.load(o.POSES_OCC / f"{r['sample_id']}.npz")["width"]) if (o.POSES_OCC / f"{r['sample_id']}.npz").exists() else 1e9
        data.append({"id": r["sample_id"], "split": r["split"], "level": r["occlusion"]["level"], "width": width,
                     "fall": FOLDER_TO_CLASS[r["visionai_label"]] == "falling", "cls": o.class_of(r), "onset": fb.onset_of(r),
                     "t": t, "trk": o.track(boxes, t, False), "trk_reloc": o.track(boxes, t, True)})

    def event(rule, c, key, params):
        return o.dtl_event(c["t"], c[key], params) if rule == "drop-then-loss" else v.vanish_event(c["t"], c[key], c["width"], params)

    def outcome(c, ev):
        if ev is None:
            return "none"
        if not c["fall"]:
            return "alarm"
        return "early" if ev < c["onset"] - 0.5 else "timely" if ev <= c["onset"] + 3.0 else "late"

    dev = [c for c in data if c["split"] == "train"]
    out = {"clips": len(data)}
    for rule, (_, grid) in RULES.items():
        for key in ("trk", "trk_reloc"):
            scored = []
            for params in grid:
                outs = [outcome(c, event(rule, c, key, params)) for c in dev]
                scored.append((params, sum(x == "timely" for x in outs), sum(x == "alarm" for x in outs) + sum(x == "early" for x in outs)))
            neg = sum(not c["fall"] for c in dev)
            ok = [s for s in scored if s[2] <= 0.05 * neg]
            # No setting within 5%: take the fewest development alarms, then the most falls.
            params, dev_timely, dev_bad = max(ok, key=lambda s: (s[1], -s[2])) if ok else min(scored, key=lambda s: (s[2], -s[1]))
            frontier = sorted({(b, max(x[1] for x in scored if x[2] <= b)) for b in sorted({x[2] for x in scored})})
            res = {"params": params, "dev_timely": f"{dev_timely}/{sum(c['fall'] for c in dev)}", "dev_alarms_or_early": f"{dev_bad}/{neg}",
                   "within_5pct": bool(ok), "dev_frontier_alarms_vs_best_timely": frontier[:15]}
            for level in ("occ45", "occ60"):
                by = defaultdict(lambda: defaultdict(int))
                for c in data:
                    if c["split"] != "val" or c["level"] != level:
                        continue
                    x = outcome(c, event(rule, c, key, params))
                    for k in (f"{'fall' if c['fall'] else 'not fall'}:{c['cls']}", "falls (all)" if c["fall"] else "non-falls (all)"):
                        by[k]["n"] += 1
                        by[k][x] += 1
                res[level] = {k: dict(val) for k, val in sorted(by.items())}
            out[f"{rule} / {key}"] = res
            f45, n45 = res["occ45"]["falls (all)"], res["occ45"]["non-falls (all)"]
            f60, n60 = res["occ60"]["falls (all)"], res["occ60"]["non-falls (all)"]
            print(f"{rule:15s} {key:10s} dev {res['dev_timely']} bad {res['dev_alarms_or_early']} | occ45 timely {f45.get('timely', 0)}/{f45['n']} alarms {n45.get('alarm', 0)}/{n45['n']} | occ60 timely {f60.get('timely', 0)}/{f60['n']} alarms {n60.get('alarm', 0)}/{n60['n']}", flush=True)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
