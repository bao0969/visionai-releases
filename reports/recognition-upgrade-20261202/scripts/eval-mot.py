"""IDF1 / MOTA / ID switches of MOT result files against MOT17 train ground truth,
on the frames the tracker actually saw (every `stride`-th frame).
Usage: python eval-mot.py <MOT17/train> <results dir> <detector> <stride> <out.json>"""
import json
import os
import sys

import motmetrics as mm
import numpy as np
if not hasattr(np, "asfarray"):
    np.asfarray = lambda a, dtype=float: np.asarray(a, dtype=dtype)  # motmetrics 1.4 on NumPy 2

train, results, detector, stride, out = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), sys.argv[5]
accs, names = [], []
for seq in sorted(s for s in os.listdir(train) if s.endswith(f"-{detector}")):
    gt = np.loadtxt(os.path.join(train, seq, "gt", "gt.txt"), delimiter=",")
    gt = gt[(gt[:, 6] == 1) & (gt[:, 7] == 1)]  # scored pedestrians only
    res = np.loadtxt(os.path.join(results, f"{seq}.txt"), delimiter=",", ndmin=2)
    acc = mm.MOTAccumulator(auto_id=False)
    frames = sorted(set(int(f) for f in gt[:, 0]))
    for f in frames:
        if (f - 1) % stride:
            continue
        g = gt[gt[:, 0] == f]
        r = res[res[:, 0] == f] if len(res) else np.zeros((0, 10))
        dist = mm.distances.iou_matrix(g[:, 2:6], r[:, 2:6], max_iou=0.5)
        acc.update(g[:, 1].astype(int).tolist(), r[:, 1].astype(int).tolist(), dist, frameid=f)
    accs.append(acc)
    names.append(seq)
mh = mm.metrics.create()
summary = mh.compute_many(accs, names=names, metrics=["idf1", "mota", "num_switches", "num_fragmentations", "mostly_tracked", "num_unique_objects"], generate_overall=True)
print(summary.to_string())
json.dump(json.loads(summary.to_json(orient="index")), open(out, "w"), indent=1)
