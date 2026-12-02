"""Finer threshold grid + relative crossing check on GMDCSA-24 OSNet embeddings."""
import json
import sys
from collections import defaultdict

import numpy as np

d = np.load(sys.argv[1])
vecs, clips, subjects = d["vecs"], d["clips"], d["subjects"]
by_clip = defaultdict(list)
for i, c in enumerate(clips):
    by_clip[c].append(i)
clip_subject = {c: subjects[idx[0]] for c, idx in by_clip.items()}
people = sorted(set(subjects))
clips_of = {p: [c for c in by_clip if clip_subject[c] == p and len(by_clip[c]) >= 6] for p in people}
rng = np.random.default_rng(11)
norm = lambda v: v / np.linalg.norm(v)
out = {}

grid = [(t, m) for t in (0.74, 0.76, 0.78, 0.80, 0.82) for m in (0.03, 0.05, 0.08)]
tally = {g: [0, 0, 0] for g in grid}
for draw in range(40):
    gallery = {p: rng.choice(clips_of[p]) for p in people}
    gvec = {p: vecs[by_clip[gallery[p]]] for p in people}
    for p in people:
        for c in clips_of[p]:
            if c == gallery[p]:
                continue
            idx = by_clip[c]
            s = rng.integers(0, len(idx) - 6 + 1)
            probe = norm(vecs[idx[s:s + 6]].mean(0))
            sc = sorted(((float((gvec[q] @ probe).max()), q) for q in people), reverse=True)
            for (t, m) in grid:
                if sc[0][0] >= t and sc[0][0] - sc[1][0] >= m:
                    tally[(t, m)][0 if sc[0][1] == p else 1] += 1
                else:
                    tally[(t, m)][2] += 1
out["grid_window6_40draws"] = {f"{t:.2f}/{m:.2f}": dict(zip(("right", "wrong", "abstain"), v, strict=True),
                                                         precision=round(v[0] / max(1, v[0] + v[1]), 3)) for (t, m), v in tally.items()}

# Crossing: tracks A (subject a) and B (subject b) touch; refs = mean of 4 frames before,
# next clean crop of the track. Same person kept if cos(s, refA) >= floor and >= cos(s, refB) + lead.
trials = []
all_clips = [c for c in by_clip if len(by_clip[c]) >= 6]
for _ in range(20000):
    ca, cb = rng.choice(all_clips, 2, replace=False)
    a, b = by_clip[ca], by_clip[cb]
    ka = rng.integers(4, len(a))
    refA = norm(vecs[a[ka - 4:ka]].mean(0))
    kb = rng.integers(4, len(b))
    refB = norm(vecs[b[kb - 4:kb]].mean(0))
    sameS = vecs[a[ka]]           # track A continues with A
    swapS = vecs[b[kb]]           # track A now follows B
    trials.append((float(sameS @ refA), float(sameS @ refB), float(swapS @ refA), float(swapS @ refB),
                   clip_subject[ca] == clip_subject[cb]))
tr = np.array([t[:4] for t in trials])
diff_subject = np.array([not t[4] for t in trials])
res = {}
for floor in (0.45, 0.5, 0.55, 0.6):
    for lead in (0.0, 0.03, 0.05):
        keep_same = (tr[:, 0] >= floor) & (tr[:, 0] >= tr[:, 1] + lead)
        keep_swap = (tr[:, 2] >= floor) & (tr[:, 2] >= tr[:, 3] + lead)
        res[f"floor{floor}/lead{lead}"] = {
            "same_kept": round(float(keep_same.mean()), 4),
            "swap_missed_all": round(float(keep_swap.mean()), 4),
            "swap_missed_diff_subject": round(float(keep_swap[diff_subject].mean()), 4),
        }
out["crossing_relative"] = res
abs_res = {}
for floor in (0.5, 0.6, 0.7):
    abs_res[str(floor)] = {"same_kept": round(float((tr[:, 0] >= floor).mean()), 4),
                           "swap_missed_diff_subject": round(float((tr[diff_subject, 2] >= floor).mean()), 4)}
out["crossing_absolute"] = abs_res
json.dump(out, open(sys.argv[2], "w"), indent=1)
for k, v in out.items():
    print(k)
    for g, r in v.items():
        print(" ", g, r)
