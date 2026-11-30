"""Train the box-trajectory verifier on train clips and evaluate v2 + verifier on validation.
Usage: python -I -X utf8 verify_exp.py --out runs/verifier-NAME [--hz 10|5] [--v2 runs/v2-tw4]"""
from __future__ import annotations

import argparse
import json
import os
import pickle
import sys
from pathlib import Path

import numpy as np

os.environ.setdefault('FALLV2_VARIANT', 'a')
HERE = Path(__file__).resolve().parent
sys.path.insert(0, r'E:\du-an'); sys.path.insert(0, str(HERE))
import verifier as V  # noqa: E402
from onset import estimate_onset  # noqa: E402

STUDY = Path(r'E:\du-an-work\fall-study-90\hare-study')
OLD = Path(r'E:\du-an\work\fall-local-20261127')


def rows():
    hare = [json.loads(l) for l in (STUDY / 'development.jsonl').open(encoding='utf-8')]
    old = [json.loads(l) for l in (OLD / 'manifest.jsonl').open(encoding='utf-8') if l.strip()]
    return [r for r in hare + old if r['split'] in ('train', 'val')]


def load_boxes(sid, hz):
    p = HERE / 'boxes10' / f'{sid}.npz'
    if not p.exists():
        return None
    z = np.load(p)
    t, b = z['t'].astype(np.float64), z['boxes'].astype(np.float64)
    if hz == 5:
        t, b = t[::2], b[::2]
    return t, b


def is_fall(r):
    return r['visionai_label'] == 'falling'


def train_set(hz, delay):
    X, y, g = [], [], []
    for r in rows():
        if r['split'] != 'train':
            continue
        tb = load_boxes(r['sample_id'], hz)
        if tb is None:
            continue
        t, b = tb
        onset = r.get('first_fall_s')
        if is_fall(r) and onset is None:
            pz = STUDY / 'combined-poses' / f"{r['sample_id']}.npz"
            if pz.exists():
                z = np.load(pz); est = estimate_onset(z['kp'], z['present'], z['t'])
                onset = est[0] if est else None
            if onset is None:
                continue
        if is_fall(r):
            anchors = [(onset + d, 1) for d in np.arange(0.3, 2.8, 0.3)] + [(a, 0) for a in np.arange(1.0, onset - 0.6, 0.5)]
        else:
            anchors = [(a, 0) for a in np.arange(1.0, float(t[-1]), 0.3)]
        for a, lab in anchors:
            if a > t[-1]:
                continue
            X.append(V.features(t, b, a, delay)); y.append(lab); g.append(r['split_group'] if 'split_group' in r else r['sample_id'])
    return np.array(X), np.array(y), g


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', type=Path, required=True)
    ap.add_argument('--hz', type=int, default=10)
    ap.add_argument('--delay', type=float, default=0.0)
    ap.add_argument('--v2', type=Path, default=HERE / 'runs' / 'v2-tw4')
    ap.add_argument('--max-fa', type=int, default=6)
    a = ap.parse_args()
    out = HERE / a.out
    out.mkdir(parents=True, exist_ok=True)
    X, y, _ = train_set(a.hz, a.delay)
    from sklearn.ensemble import HistGradientBoostingClassifier
    model = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, l2_regularization=1.0,
                                           class_weight='balanced', random_state=20261028).fit(X, y)
    (out / 'model.pkl').write_bytes(pickle.dumps(model))
    info = {'hz': a.hz, 'delay': a.delay, 'train_anchors': int(len(y)), 'positive_anchors': int(y.sum())}

    # validation: v2 runs (cached), verifier at each confirmed run
    import proxy2
    from proxy import clip_arrays
    import fallv2
    cache = HERE / 'cache-v2a-val.pkl'
    clips = proxy2.load_val(proxy2.REPLAY)
    if cache.exists():
        feats = pickle.loads(cache.read_bytes())
    else:
        feats = [proxy2.clip_features(*clip_arrays(c), 1.2, fallv2.window_features_v2) for c in clips]
        cache.write_bytes(pickle.dumps(feats))
    v2m = pickle.loads((a.v2 / 'model.pkl').read_bytes())
    series = [proxy2.series_for(v2m, r) for r in feats]
    boxes = [load_boxes(c['sample_id'], a.hz) for c in clips]
    missing = sum(b is None for b in boxes)
    vcache = {}

    def vscore(ci, tt):
        key = (ci, round(tt, 3))
        if key not in vcache:
            tb = boxes[ci]
            vcache[key] = 0.0 if tb is None else float(model.predict_proba(V.features(tb[0], tb[1], tt, a.delay)[None])[0, 1])
        return vcache[key]

    def alarms(ci, s, thr, vthr):
        starts, since, last, open_last = [], None, None, None
        for tt, p in s:
            if p >= thr:
                if not (last is not None and tt - last <= 1.2):
                    since = tt
                last = tt
                if tt - since >= 0.3 - 1e-9 and since != tt and (vthr <= 0 or vscore(ci, tt) >= vthr):
                    if open_last is None or tt - open_last > 5:
                        starts.append(tt + a.delay)
                    open_last = tt
            else:
                since = last = None
        return starts

    timed = sum(c['truth'] == 'falling' and c['first_fall_s'] is not None for c in clips)
    neg = sum(c['truth'] != 'falling' for c in clips)
    table = []
    for thr in (0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.925, 0.95, 0.975):
        for vthr in (0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95):
            hit = fa = 0
            for ci, (c, s) in enumerate(zip(clips, series, strict=True)):
                st = alarms(ci, s, thr, vthr)
                if c['truth'] == 'falling':
                    if c['first_fall_s'] is not None:
                        hit += any(c['first_fall_s'] <= x <= c['first_fall_s'] + 3 for x in st)
                else:
                    fa += bool(st)
            table.append((thr, vthr, hit, fa))
    ok = [r for r in table if r[3] <= a.max_fa]
    best = max(ok, key=lambda r: (r[2], -r[3]))
    info.update(best={'v2_threshold': best[0], 'verifier_threshold': best[1], 'hit': best[2], 'timed': timed,
                      'false_clips': best[3], 'negatives': neg}, val_clips_without_boxes=missing)
    (out / 'eval.json').write_text(json.dumps({**info, 'table': table}, indent=1), encoding='utf-8')
    print(json.dumps(info))
    top = sorted(ok, key=lambda r: (-r[2], r[3]))[:8]
    print('top (v2 thr, verifier thr, hit, fa):', top)


if __name__ == '__main__':
    main()
