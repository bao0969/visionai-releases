"""Thresholds for body re-ID on GMDCSA-24 (4 people, similar dark clothes).

Protocol A mirrors reports/face-identity-20261125.md (clothing colour):
gallery = one clip per person (all frames, as if named by face), probe = every
other clip; the probe descriptor is the normalised mean of a window of W frames
(the runtime's track mean), its score against a person is the best cosine with
any of that person's gallery samples. 20 draws.
Also: frame-to-track similarity within a clip (same person) vs across people,
used for the swap check.
"""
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
clips_of = {p: [c for c in by_clip if clip_subject[c] == p and len(by_clip[c]) >= 3] for p in people}
rng = np.random.default_rng(7)


def norm(v):
    return v / np.linalg.norm(v)


results = {}
for W in (3, 6):
    grid = [(t, m) for t in (0.55, 0.60, 0.65, 0.70, 0.75, 0.80) for m in (0.03, 0.05, 0.08, 0.10)]
    tally = {g: [0, 0, 0] for g in grid}
    for draw in range(20):
        gallery = {p: rng.choice(clips_of[p]) for p in people}
        gvec = {p: vecs[by_clip[gallery[p]]] for p in people}
        for p in people:
            for c in clips_of[p]:
                if c == gallery[p]:
                    continue
                idx = by_clip[c]
                s = rng.integers(0, max(1, len(idx) - W + 1))
                probe = norm(vecs[idx[s:s + W]].mean(0))
                scores = sorted(((float((gvec[q] @ probe).max()), q) for q in people), reverse=True)
                (b, bp), (s2, _) = scores[0], scores[1]
                for (t, m) in grid:
                    if b >= t and b - s2 >= m:
                        tally[(t, m)][0 if bp == p else 1] += 1
                    else:
                        tally[(t, m)][2] += 1
    results[f"window{W}"] = {f"{t:.2f}/{m:.2f}": dict(zip(("right", "wrong", "abstain"), v, strict=True)) for (t, m), v in tally.items()}

# Same-track continuity: frame vs mean of earlier frames of its clip, and vs other people's clip means.
same, other = [], []
clip_means = {c: norm(vecs[idx].mean(0)) for c, idx in by_clip.items()}
for c, idx in by_clip.items():
    for k in range(3, len(idx)):
        ref = norm(vecs[idx[:k]].mean(0))
        same.append(float(vecs[idx[k]] @ ref))
for c, idx in by_clip.items():
    for c2, m in clip_means.items():
        if clip_subject[c2] != clip_subject[c]:
            other.extend(float(vecs[i] @ m) for i in idx[:2])
q = lambda a, ps: {f"p{p}": round(float(np.percentile(a, p)), 3) for p in ps}
results["continuity_same_track"] = q(same, (1, 5, 10, 50))
results["continuity_other_person"] = q(other, (50, 90, 95, 99, 99.9))
# Pairwise clip-mean similarity: same subject (other clip, maybe other clothes) vs different subject
ss, ds = [], []
cl = list(clip_means)
for i in range(len(cl)):
    for j in range(i + 1, len(cl)):
        s = float(clip_means[cl[i]] @ clip_means[cl[j]])
        (ss if clip_subject[cl[i]] == clip_subject[cl[j]] else ds).append(s)
results["clipmean_same_subject"] = q(ss, (10, 50, 90))
results["clipmean_diff_subject"] = q(ds, (50, 90, 99, 99.9))
results["frames"] = int(len(vecs))
results["clips"] = int(len(by_clip))
json.dump(results, open(sys.argv[2], "w"), indent=1)
for k, v in results.items():
    if k.startswith("window"):
        print(k)
        for g, r in v.items():
            print(" ", g, r)
    else:
        print(k, v)
