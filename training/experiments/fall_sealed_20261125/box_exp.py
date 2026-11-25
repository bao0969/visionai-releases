"""Validation-only experiment: do detector person-box features help falls?

Boxes come from training/extract_person_boxes.py (the shipped COCO detector at
the 3 Hz pose times). Each pose slot gets the box that best overlaps its
skeleton, or, when the skeleton is missing, the box that best overlaps its
previous box - the dashboard's tracker keeps a box even when pose fails.
Clip score = max window P(falling) over both slots. Reports clip AUROC and
falls caught at <= 2% false clips on the sealed-protocol validation split.
Run from the repository root.
"""
import json, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, '.')
import os
from training.pose_action_features import window_spans, window_features, browser_cadence, FEATURES, mirror
DRAWS = int(os.environ.get('DRAWS', '2'))
MIRROR = os.environ.get('MIRROR') == '1'
SMOOTH = os.environ.get('SMOOTH') == '1'
from training.train_pose_action import FOLDER_TO_CLASS, window_label, lying_down, _rng

POSES = Path('datasets/prepared/pose-actions/poses-3hz')
BOXES = Path('datasets/prepared/pose-actions/boxes-3hz')
MAN = Path('behavior-dataset/manifests-sealed')
LOOKBACK_S = 6.0
BOX_FEATURES = 14


def iou(a, b):
    x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    return inter / max(1e-6, (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)


def assign(kp, present, boxes, slot):
    """[N, 4] box per sample for one slot (nan when none)."""
    out = np.full((len(kp), 4), np.nan)
    prev = None
    for i in range(len(kp)):
        cands = [b[:4] for b in boxes[i] if b[4] >= 0]
        if not cands:
            prev = None if prev is None else prev
            continue
        best = None
        if present[i, slot]:
            vis = kp[i, slot, :, 2] >= 0.3
            if vis.sum() >= 4:
                xs, ys = kp[i, slot, vis, 0], kp[i, slot, vis, 1]
                sk = (xs.min(), ys.min(), xs.max(), ys.max())
                score, b = max(((iou(sk, c), c) for c in cands), key=lambda x: x[0])
                if score >= 0.1:
                    best = b
        if best is None and prev is not None:
            score, b = max(((iou(prev, c), c) for c in cands), key=lambda x: x[0])
            if score >= 0.3:
                best = b
        if best is not None:
            out[i] = best
            prev = best
    return out


def box_features(t, bx, lo, hi):
    """Features over the window [lo, hi) using up to LOOKBACK_S of earlier boxes."""
    end_t = t[hi - 1]
    look = [i for i in range(hi) if t[i] > end_t - LOOKBACK_S and not np.isnan(bx[i, 0])]
    win = [i for i in range(lo, hi) if not np.isnan(bx[i, 0])]
    if len(win) < 2 or not look:
        return np.zeros(BOX_FEATURES)
    h = bx[:, 3] - bx[:, 1]
    w = np.maximum(bx[:, 2] - bx[:, 0], 1.0)
    hmax = max(float(np.nanmax(h[look])), 1.0)
    wmax = max(float(np.nanmax(w[look])), 1.0)
    asp = np.log(np.maximum(h, 1.0) / w)
    last = win[-1]
    top_drop = bottom_drop = centre_drop = speed = 0.0
    for a in look:
        for b in look:
            dt = t[b] - t[a]
            if 0 < dt <= 1.5 and b >= lo:
                td = (bx[b, 1] - bx[a, 1]) / hmax
                top_drop = max(top_drop, td)
                bottom_drop = max(bottom_drop, (bx[b, 3] - bx[a, 3]) / hmax)
                centre_drop = max(centre_drop, ((bx[b, 1] + bx[b, 3]) - (bx[a, 1] + bx[a, 3])) / 2 / hmax)
                speed = max(speed, td / dt)
    return np.array([
        asp[last], min(asp[i] for i in win), asp[last] - asp[look[0]], max(asp[i] for i in look) - asp[last],
        h[last] / hmax, min(h[i] for i in win) / hmax, w[last] / wmax,
        top_drop, bottom_drop, centre_drop, min(speed, 5.0),
        len(win) / max(1, hi - lo), float(t[last] - t[look[0]]), 1.0,
    ])


def clip_rows(r, draw, flip=False):
    p, q = POSES / f"{r['sample_id']}.npz", BOXES / f"{r['sample_id']}.npz"
    if not (p.exists() and q.exists()):
        return None
    d, e = np.load(p), np.load(q)
    keep = browser_cadence(d['t'].astype(np.float64), _rng(r['sample_id'], draw))
    kp, present, t, boxes = d['kp'][keep], d['present'][keep], d['t'].astype(np.float64)[keep], e['boxes'][keep]
    if flip:
        width = float(d['width'])
        kp = mirror(kp, width)
        boxes = boxes.copy()
        valid = boxes[..., 4] >= 0
        x1 = np.where(valid, width - boxes[..., 2], boxes[..., 0]); x2 = np.where(valid, width - boxes[..., 0], boxes[..., 2])
        boxes[..., 0], boxes[..., 2] = x1, x2
    slots = [assign(kp, present, boxes, s) for s in range(kp.shape[1])]
    rows = []
    for lo, hi in window_spans(t):
        base = window_features(kp[lo:hi], present[lo:hi], t[lo:hi])
        w = {'start_s': float(t[lo]), 'end_s': float(t[hi - 1])}
        for s, bx in enumerate(slots):
            bf = box_features(t, bx, lo, hi)
            if base is None and bf[-1] == 0:
                continue
            rows.append((base if base is not None else np.zeros(FEATURES), bf, base is not None, window_label(r, w, None), lying_down(r, w), s))
    return rows


train, val = [], {}
for name in ['sphar', 'gmdcsa24', 'caucafall', 'running-posture', 'shreeya']:
    for line in (MAN / f'{name}.jsonl').read_text().splitlines():
        r = json.loads(line)
        if r['split'] not in ('train', 'val') or r['visionai_label'] not in FOLDER_TO_CLASS:
            continue
        if r['split'] == 'train':
            if r.get('trainable') is False:
                continue
            for draw in range(DRAWS):
                for flip in ((False, True) if MIRROR else (False,)):
                    rows = clip_rows(r, draw, flip)
                    if rows:
                        train += [row for row in rows if row[3] is not None and row[5] == 0]
        else:
            rows = clip_rows(r, 0)
            val[r['sample_id']] = (FOLDER_TO_CLASS[r['visionai_label']] == 'falling', rows or [])

print('train windows', len(train), 'val clips', len(val), 'val falls', sum(f for f, _ in val.values()), flush=True)
y = np.array([1 if row[3] == 'falling' else 0 for row in train])
wgt = np.array([5.0 if row[4] and row[3] != 'falling' else 1.0 for row in train])
B = np.array([row[0] for row in train]); X = np.array([row[1] for row in train]); P = np.array([row[2] for row in train], float)

from sklearn.ensemble import HistGradientBoostingClassifier


def report(name, fit_x, val_x):
    m = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, l2_regularization=1.0,
                                       class_weight='balanced', random_state=0).fit(fit_x, y, sample_weight=wgt)
    scores = []
    ids = []
    for sid, (isf, rows) in val.items():
        ids.append(sid)
        if not rows:
            s = 0.0
        else:
            pr = m.predict_proba(np.array([val_x(r) for r in rows]))[:, 1]
            if SMOOTH:  # two consecutive windows of the same slot must both be high
                best = 0.0
                for slot in (0, 1):
                    seq = [p for p, r in zip(pr, rows, strict=True) if r[5] == slot]
                    best = max([best] + [min(a, b) for a, b in zip(seq, seq[1:], strict=False)])
                s = best
            else:
                s = float(pr.max())
        scores.append((isf, s))
    pos = [s for f, s in scores if f]; neg = sorted([s for f, s in scores if not f], reverse=True)
    th = neg[int(0.02 * len(neg))]
    auc = np.mean([(a > b) + 0.5 * (a == b) for a in pos for b in neg])
    print(f'{name:28s} clipAUROC {auc:.3f} recall@2% {sum(s > th for s in pos)}/{len(pos)}', flush=True)
    if os.environ.get('DETAIL') == '1':
        src = lambda sid: sid.split('.')[0]
        for source in sorted({src(i) for i in ids}):
            f = [(i, sc) for i, (isf, sc) in zip(ids, scores, strict=True) if isf and src(i) == source]
            n = [(i, sc) for i, (isf, sc) in zip(ids, scores, strict=True) if not isf and src(i) == source]
            print(f'   {source:16s} falls {sum(sc > th for _, sc in f)}/{len(f)}  false {sum(sc > th for _, sc in n)}/{len(n)}')
        top = sorted([(sc, i) for i, (isf, sc) in zip(ids, scores, strict=True) if not isf], reverse=True)[:8]
        print('   top negatives:', ', '.join(f'{i}:{sc:.3f}' for sc, i in top))


report('skeleton only', np.hstack([B, P[:, None]]), lambda r: np.hstack([r[0], [float(r[2])]]))
report('boxes only', X, lambda r: r[1])
report('skeleton + boxes', np.hstack([B, P[:, None], X]), lambda r: np.hstack([r[0], [float(r[2])], r[1]]))
