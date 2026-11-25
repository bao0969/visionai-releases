"""Quick validation experiment: do fall-physics features separate falls better?
Clip score = max window P(falling). Reports clip AUROC and recall at <=2% false clips (val only)."""
import json, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, '.')
from training.pose_action_features import clip_windows, window_spans, window_features, mirror, _person_track, _person_features, MIN_SAMPLES, MIN_SPAN_S
from training.train_pose_action import FOLDER_TO_CLASS, window_label, _views, lying_down
from training.fall_physics_features import fall_features, FALL_FEATURES

import os
POSES = Path('./datasets/prepared/pose-actions/' + os.environ.get('POSEDIR', 'poses-3hz'))
CAD = os.environ.get('CAD', 'browser')
MAN = Path('./behavior-dataset/manifests-sealed')
rows = []
for name in ['sphar', 'gmdcsa24', 'caucafall', 'running-posture', 'shreeya']:
    for line in (MAN / f'{name}.jsonl').read_text().splitlines():
        r = json.loads(line)
        if r['split'] not in ('train', 'val') or r['visionai_label'] not in FOLDER_TO_CLASS:
            continue
        if r['split'] == 'train' and r.get('trainable') is False:
            continue
        p = POSES / f"{r['sample_id']}.npz"
        if p.exists():
            rows.append((r, p))

def own_features(kp, present, t, slot):
    if len(t) < MIN_SAMPLES or t[-1] - t[0] < MIN_SPAN_S:
        return None
    kp64, t64 = kp.astype(np.float64), t.astype(np.float64)
    dt = np.maximum(np.diff(t64), 1e-3)
    track = _person_track(kp64[:, slot], present[:, slot], t64)
    if track is None:
        return None
    return _person_features(track, dt)

def own_windows(r, d, draw, flip=False, slots=(0,)):
    kp, present, t = _views(d, r['sample_id'], CAD, draw)
    if flip:
        kp = mirror(kp, float(d['width']))
    out = []
    for slot in slots:
        for lo, hi in window_spans(t):
            base = own_features(kp[lo:hi], present[lo:hi], t[lo:hi], slot)
            if base is None:
                continue
            phys = fall_features(kp[lo:hi, slot], present[lo:hi, slot], t[lo:hi])
            w = {'start_s': float(t[lo]), 'end_s': float(t[hi - 1])}
            out.append((base, phys, window_label(r, w, 'other_normal' if AFTER else None), lying_down(r, w)))
    return out

def windows_of(r, d, draw, flip=False):
    kp, present, t = _views(d, r['sample_id'], CAD, draw)
    if flip:
        kp = mirror(kp, float(d['width']))
    out = []
    for lo, hi in window_spans(t):
        base = window_features(kp[lo:hi], present[lo:hi], t[lo:hi])
        if base is None:
            continue
        phys = fall_features(kp[lo:hi, 0], present[lo:hi, 0], t[lo:hi])
        w = {'start_s': float(t[lo]), 'end_s': float(t[hi - 1])}
        out.append((base, phys, window_label(r, w, 'other_normal' if AFTER else None), lying_down(r, w)))
    return out

AFTER = '--after' in sys.argv
OWN = '--own' in sys.argv
BINARY = '--binary' in sys.argv
Xb, Xp, y, wgt, clip_of = [], [], [], [], []
val = {}
for r, p in rows:
    d = np.load(p)
    cls = FOLDER_TO_CLASS[r['visionai_label']]
    if r['split'] == 'train':
        for draw in range(3):
            for flip in (False, True):
                for base, phys, lab, lying in (own_windows(r, d, draw, flip) if OWN else windows_of(r, d, draw, flip)):
                    if lab is None:
                        continue
                    lab = ('falling' if lab == 'falling' else 'other') if BINARY else (lab if lab in ('falling', 'running') else 'other_normal')
                    Xb.append(base); Xp.append(phys); y.append(lab); wgt.append(5.0 if lying and lab != 'falling' else 1.0)
    else:
        ws = own_windows(r, d, 0, slots=(0, 1)) if OWN else windows_of(r, d, 0)
        val[r['sample_id']] = (cls, r['source'], [(b, ph) for b, ph, _, _ in ws])

Xb, Xp, y, wgt = np.array(Xb), np.array(Xp), np.array(y), np.array(wgt)
print('train windows', len(y), {k: int((y == k).sum()) for k in set(y)})
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

def evaluate(name, model, feats):
    X = feats(Xb, Xp)
    model.fit(X, y, **({'logisticregression__sample_weight': wgt} if hasattr(model, 'named_steps') else {'sample_weight': wgt}))
    fi = list(model.classes_).index('falling')
    scores = []
    for sid, (cls, src, ws) in val.items():
        s = 0.0 if not ws else float(model.predict_proba(feats(np.array([b for b, _ in ws]), np.array([p for _, p in ws])))[:, fi].max())
        scores.append((cls == 'falling', s, sid))
    pos = [s for f, s, _ in scores if f]; neg = sorted([s for f, s, _ in scores if not f], reverse=True)
    cap = int(0.02 * len(neg)); th = neg[cap]
    auc = np.mean([(a > b) + 0.5 * (a == b) for a in pos for b in neg])
    print(f'{name:28s} clipAUROC {auc:.3f} recall@2% {sum(s > th for s in pos)}/{len(pos)} (thr>{th:.3f})')
    return model

LR = lambda C=0.3: make_pipeline(StandardScaler(), LogisticRegression(C=C, max_iter=4000, class_weight='balanced'))
HGB = lambda: HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, l2_regularization=1.0, class_weight='balanced', random_state=1)
evaluate('logreg base', LR(), lambda b, p: b)
evaluate('logreg base+phys', LR(), lambda b, p: np.hstack([b, p]))
evaluate('logreg phys', LR(1.0), lambda b, p: p)
evaluate('hgb base+phys', HGB(), lambda b, p: np.hstack([b, p]))
evaluate('hgb phys', HGB(), lambda b, p: p)
