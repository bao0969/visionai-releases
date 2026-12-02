"""AdaFace feature norm as a face-quality gate.
For clean / 40 px / 28 px probes against clean gallery images: by probe-norm bin,
genuine pass rate at the 1e-4 FAR threshold and impostor exceedance.
Usage: python quality_analysis.py <bench dir>"""
import json
import os
import sys

import numpy as np

bench = sys.argv[1]
z = np.load(os.path.join(bench, "aligned.npz"), allow_pickle=True)
ident = np.array(z["names"])
rng = np.random.default_rng(9)
by = {}
for i, n in enumerate(ident):
    by.setdefault(n, []).append(i)
gen = np.array([(a, b) for idx in by.values() if len(idx) > 1 for x, a in enumerate(idx) for b in idx[x + 1:]])
ia, ib = rng.integers(0, len(ident), 1_200_000), rng.integers(0, len(ident), 1_200_000)
k = ident[ia] != ident[ib]
imp = np.stack([ia[k], ib[k]], 1)[:1_000_000]
clean = np.load(os.path.join(bench, "emb-adaface-clean.npy"))
u = lambda e: e / np.linalg.norm(e, axis=1, keepdims=True)
cu = u(clean)
out = {}
thr = None
for variant in ("clean", "40", "28"):
    raw = np.load(os.path.join(bench, f"emb-adaface-{variant}.npy"))
    norms = np.linalg.norm(raw, axis=1)
    pu = u(raw)
    g = (cu[gen[:, 0]] * pu[gen[:, 1]]).sum(1)
    i = (cu[imp[:, 0]] * pu[imp[:, 1]]).sum(1)
    if thr is None:
        thr = float(np.quantile(i, 1 - 1e-4))
    gq, iq = norms[gen[:, 1]], norms[imp[:, 1]]
    bins = [0, 10, 15, 20, 25, 30, 1e9]
    rows = []
    for lo, hi in zip(bins[:-1], bins[1:], strict=True):
        gm, im = (gq >= lo) & (gq < hi), (iq >= lo) & (iq < hi)
        rows.append({"norm": f"{lo}-{hi if hi < 1e9 else 'inf'}", "genuine_pairs": int(gm.sum()),
                     "genuine_pass": round(float((g[gm] >= thr).mean()), 4) if gm.any() else None,
                     "impostor_pairs": int(im.sum()),
                     "impostor_exceed": round(float((i[im] >= thr).mean()), 6) if im.any() else None})
    out[variant] = {"norm_p10_p50_p90": [round(float(np.percentile(norms, p)), 2) for p in (10, 50, 90)], "bins": rows}
out["threshold_far1e-4_clean"] = round(thr, 4)
print(json.dumps(out, indent=1))
json.dump(out, open(os.path.join(bench, "quality.json"), "w"), indent=1)
