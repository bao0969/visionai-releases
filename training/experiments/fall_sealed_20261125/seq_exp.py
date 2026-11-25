"""Sequence representation + MLP for falls (validation-only experiment)."""
import json, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, '.')
from training.pose_action_features import window_spans, mirror
from training.train_pose_action import FOLDER_TO_CLASS, window_label, _views, lying_down

POSES = Path('./datasets/prepared/pose-actions/poses-3hz')
MAN = Path('./behavior-dataset/manifests-sealed')
JOINTS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]
STEPS = 9
rng = np.random.default_rng(0)

def seq_features(kp, present, t, slot, aug=None):
    ok = present[:, slot] & (kp[:, slot, [11, 12, 23, 24], 2] >= 0.3).all(axis=1)
    idx = np.flatnonzero(ok)
    if len(idx) < 4 or t[idx[-1]] - t[idx[0]] < 1.0:
        return None
    p = kp[idx, slot][:, JOINTS, :].astype(np.float64)
    tt = t[idx].astype(np.float64)
    vis = p[:, :, 2] >= 0.3
    xy = p[:, :, :2].copy()
    if aug is not None:
        ang, sc = aug
        c, s = np.cos(ang), np.sin(ang)
        ctr = xy.reshape(-1, 2).mean(0)
        xy = (xy - ctr) @ np.array([[c, -s], [s, c]]).T * sc + ctr
    ext = []
    for i in range(len(xy)):
        v = xy[i][vis[i]] if vis[i].any() else xy[i]
        ext.append(max(np.ptp(v[:, 0]), np.ptp(v[:, 1]), 1.0))
    scale = max(ext)
    hip = xy[:, [7, 8]].mean(1)
    rel = (xy - hip[:, None]) / scale                          # body shape
    hip0 = hip[0]
    absy = np.stack([(hip[:, 1] - hip0[1]) / scale, (xy[:, 0, 1] - hip0[1]) / scale, np.array(ext) / scale], 1)
    grid = np.linspace(tt[0], tt[-1], STEPS)
    feat = []
    for arr in (rel.reshape(len(tt), -1), absy):
        feat.append(np.stack([np.interp(grid, tt, arr[:, k]) for k in range(arr.shape[1])], 1))
    seq = np.concatenate(feat, 1)                              # [STEPS, 29]
    vel = np.diff(seq, axis=0) / max((tt[-1] - tt[0]) / (STEPS - 1), 1e-3)
    return np.concatenate([seq.ravel(), vel.ravel(), [tt[-1] - tt[0], ok.mean()]])

def windows(r, d, draw, flip, slots, augs=(None,)):
    kp, present, t = _views(d, r['sample_id'], 'browser', draw)
    if flip:
        kp = mirror(kp, float(d['width']))
    out = []
    for slot in slots:
        for lo, hi in window_spans(t):
            w = {'start_s': float(t[lo]), 'end_s': float(t[hi - 1])}
            lab = window_label(r, w, None)
            for aug in augs:
                f = seq_features(kp[lo:hi], present[lo:hi], t[lo:hi], slot, aug)
                if f is not None:
                    out.append((f, lab, lying_down(r, w)))
    return out

X, y, wgt, val = [], [], [], {}
for name in ['sphar', 'gmdcsa24', 'caucafall', 'running-posture', 'shreeya']:
    for line in (MAN / f'{name}.jsonl').read_text().splitlines():
        r = json.loads(line)
        if r['split'] not in ('train', 'val') or r['visionai_label'] not in FOLDER_TO_CLASS:
            continue
        p = POSES / f"{r['sample_id']}.npz"
        if not p.exists():
            continue
        d = np.load(p)
        if r['split'] == 'train':
            if r.get('trainable') is False:
                continue
            fallclip = FOLDER_TO_CLASS[r['visionai_label']] == 'falling'
            augs = [None] + [(rng.uniform(-0.25, 0.25), rng.uniform(0.85, 1.15)) for _ in range(3 if fallclip else 1)]
            for draw in range(3):
                for flip in (False, True):
                    for f, lab, lying in windows(r, d, draw, flip, (0,), augs):
                        if lab is None:
                            continue
                        X.append(f); y.append(1 if lab == 'falling' else 0); wgt.append(5.0 if lying and lab != 'falling' else 1.0)
        else:
            val[r['sample_id']] = (FOLDER_TO_CLASS[r['visionai_label']] == 'falling', [f for f, _, _ in windows(r, d, 0, False, (0, 1))])

X, y, wgt = np.array(X), np.array(y), np.array(wgt)
print('train', X.shape, 'falls', int(y.sum()))
from sklearn.neural_network import MLPClassifier
from sklearn.preprocessing import StandardScaler
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
sc = StandardScaler().fit(X)
Xs = sc.transform(X)

def report(name, predict):
    scores = [(isf, 0.0 if not ws else float(predict(np.array(ws)).max())) for isf, ws in val.values()]
    pos = [s for f, s in scores if f]; neg = sorted([s for f, s in scores if not f], reverse=True)
    th = neg[int(0.02 * len(neg))]
    auc = np.mean([(a > b) + 0.5 * (a == b) for a in pos for b in neg])
    print(f'{name:22s} clipAUROC {auc:.3f} recall@2% {sum(s > th for s in pos)}/{len(pos)}', flush=True)

# Balance by oversampling falls for the MLP (no sample_weight support).
rep = np.concatenate([np.arange(len(y))] + [np.flatnonzero(y == 1)] * 6 + [np.flatnonzero(wgt > 1)] * 4)
for hidden, alpha in [((64,), 1e-3), ((128, 32), 1e-3), ((64,), 1e-2)]:
    mlp = MLPClassifier(hidden_layer_sizes=hidden, alpha=alpha, max_iter=200, early_stopping=True, random_state=0).fit(Xs[rep], y[rep])
    report(f'mlp {hidden} a={alpha}', lambda W: mlp.predict_proba(sc.transform(W))[:, 1])
lr = LogisticRegression(C=0.1, max_iter=4000, class_weight='balanced').fit(Xs, y, sample_weight=wgt)
report('logreg seq', lambda W: lr.predict_proba(sc.transform(W))[:, 1])
hgb = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, class_weight='balanced', random_state=0).fit(X, y, sample_weight=wgt)
report('hgb seq', lambda W: hgb.predict_proba(W)[:, 1])
