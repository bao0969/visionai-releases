"""Fall training experiment on the fall-study-90 data, written to E:\\du-an-work\\fall-claude only.

Reuses E:\\du-an\\training\\train_pose_action.py unchanged. Differences from run_hare_study.py are flags:
  --pseudo        HARE train fall clips get a pose-estimated onset (onset.py), so only windows around the
                  drop are 'falling' (whole-clip labels otherwise). Validation/test rows are never touched.
  --after-fall    windows starting after the fall span are trained as other_normal (lying is not falling).
  --drop-unonset  HARE train falls without an onset estimate contribute no falling windows.
Usage: python -I -X utf8 train_exp.py --out runs/NAME [--pseudo] [--after-fall] [--kind hgb] ..."""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
REPO = Path(r'E:\du-an')
STUDY = Path(r'E:\du-an-work\fall-study-90')
RUN = STUDY / 'hare-study'
OLD = REPO / 'work' / 'fall-local-20261127'
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(HERE))
from training import train_pose_action as train  # noqa: E402
from onset import estimate_onset  # noqa: E402


def rows_for_training(pseudo: bool, drop_unonset: bool):
    hare = [json.loads(l) for l in (RUN / 'development.jsonl').read_text(encoding='utf-8').splitlines() if l.strip()]
    old = [json.loads(l) for l in (OLD / 'manifest.jsonl').read_text(encoding='utf-8').splitlines() if l.strip()]
    old = [r for r in old if r['split'] in ('train', 'val')]
    stats = {'hare_train_falls': 0, 'pseudo_onsets': 0, 'no_onset': 0}
    for r in hare:
        if r['visionai_label'] == 'other_normal':
            r['visionai_label'] = 'normal'
        if r['split'] == 'train' and r['visionai_label'] == 'falling':
            stats['hare_train_falls'] += 1
            if pseudo:
                z = np.load(RUN / 'combined-poses' / f"{r['sample_id']}.npz")
                est = estimate_onset(z['kp'], z['present'], z['t'])
                if est is not None:
                    r['first_fall_s'] = est[0]
                    r['onset_source'] = 'pose_estimate'
                    stats['pseudo_onsets'] += 1
                else:
                    stats['no_onset'] += 1
                    if drop_unonset:
                        r['_drop_falls'] = True
    return hare + old, stats


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', type=Path, required=True)
    ap.add_argument('--kind', default='hgb')
    ap.add_argument('--draws', type=int, default=2)
    ap.add_argument('--lying-weight', type=float, default=10)
    ap.add_argument('--timed-weight', type=float, default=12)
    ap.add_argument('--hard-neg-weight', type=float, default=2)
    ap.add_argument('--pseudo', action='store_true')
    ap.add_argument('--after-fall', action='store_true')
    ap.add_argument('--drop-unonset', action='store_true')
    ap.add_argument('--hgb-iter', type=int, default=300)
    ap.add_argument('--hgb-leaves', type=int, default=15)
    ap.add_argument('--hgb-lr', type=float, default=0.05)
    ap.add_argument('--features', choices=('v1', 'v2', 'v3'), default='v1')
    ap.add_argument('--mlp', default='128,64', help='v3/mlp hidden sizes')
    ap.add_argument('--alpha', type=float, default=1e-3)
    ap.add_argument('--dense', action='store_true', help='v2: a training window ends at every pose sample')
    ap.add_argument('--hardneg', type=float, default=0, help='weight factor for non-fall windows scored high out of fold')
    ap.add_argument('--hardneg-p', type=float, default=0.5)
    ap.add_argument('--hardpos', type=float, default=0, help='weight factor for fall windows scored low out of fold')
    ap.add_argument('--folds', type=int, default=4)
    a = ap.parse_args()
    if a.features == 'v2':
        import fallv2
        train.clip_windows = fallv2.clip_windows_v2
        train.FEATURES = fallv2.FEATURES_V2
        fallv2.DENSE = a.dense
    if a.features == 'v3':
        import seqv3
        train.clip_windows = seqv3.clip_windows_v3
        train.FEATURES = seqv3.FEATURES_V3
    out = HERE / a.out
    out.mkdir(parents=True, exist_ok=False)
    t0 = time.time()
    rows, stats = rows_for_training(a.pseudo, a.drop_unonset)
    manifest = out / 'train-manifest.jsonl'
    manifest.write_text(''.join(json.dumps(r) + '\n' for r in rows if r['split'] == 'train'), encoding='utf-8')
    clips, missing = train.load_clips([manifest], RUN / 'combined-poses', 'browser', a.draws, True,
                                      'other_normal' if a.after_fall else None)
    clips = [c for c in clips if c['split'] == 'train' and c['trainable']]
    for clip in clips:
        for w in clip['windows'] + clip['augmented_windows']:
            if w['label'] not in (None, 'falling'):
                w['label'] = 'other_normal'
            if clip.get('_drop_falls') and w['label'] == 'falling':
                w['label'] = None
    x, y = train.stack(clips, augment=True)
    weights = train.sample_weights(clips, True, a.lying_weight)
    off = 0
    for clip in clips:
        labels = [w['label'] for w in clip['windows'] + clip['augmented_windows'] if w['label'] is not None]
        for i, lab in enumerate(labels, off):
            if lab == 'falling' and clip.get('first_fall_s') is not None:
                weights[i] *= a.timed_weight
            elif lab != 'falling' and clip.get('source_label', '').upper() in {'NGD', 'SIT'}:
                weights[i] *= a.hard_neg_weight
        off += len(labels)
    assert off == len(weights) == len(y)
    hard = {}
    if a.hardneg or a.hardpos:
        groups = np.array([c['split_group'] for c in clips for w in c['windows'] + c['augmented_windows'] if w['label'] is not None])
        names = sorted(set(groups))
        order = sorted(names, key=lambda g: hashlib.sha256(f'{train.SEED}:{g}'.encode()).hexdigest())
        fold_of = {g: i % a.folds for i, g in enumerate(order)}
        fold = np.array([fold_of[g] for g in groups])
        oof = np.zeros(len(y))
        fall_ix = train.CLASSES.index('falling')
        for k in range(a.folds):
            tr, te = fold != k, fold == k
            m = train.fit_model(a.kind, x[tr], y[tr], weights[tr])
            oof[te] = train.full_proba(m, x[te])[:, fall_ix]
        is_fall = y == fall_ix
        hn = (~is_fall) & (oof >= a.hardneg_p)
        hp = is_fall & (oof < 0.5)
        if a.hardneg:
            weights[hn] *= a.hardneg
        if a.hardpos:
            weights[hp] *= a.hardpos
        hard = {'hard_negative_windows': int(hn.sum()), 'hard_positive_windows': int(hp.sum()),
                'negative_windows': int((~is_fall).sum()), 'fall_windows': int(is_fall.sum())}
    if a.kind == 'mlp':
        from sklearn.neural_network import MLPClassifier
        from sklearn.pipeline import make_pipeline
        from sklearn.preprocessing import StandardScaler
        rng = np.random.default_rng(train.SEED)
        yb = (y == train.CLASSES.index('falling')).astype(int)
        # class balance x sample weights, by weighted resampling (sklearn 1.5 MLP takes no sample_weight)
        w = weights * np.where(yb == 1, len(yb) / (2 * yb.sum()), len(yb) / (2 * (len(yb) - yb.sum())))
        pick = rng.choice(len(yb), size=2 * len(yb), p=w / w.sum())
        model = make_pipeline(StandardScaler(), MLPClassifier(tuple(int(v) for v in a.mlp.split(',')), alpha=a.alpha,
                              batch_size=512, learning_rate_init=1e-3, max_iter=60, early_stopping=True,
                              validation_fraction=0.1, n_iter_no_change=6, random_state=train.SEED))
        model.fit(x[pick], np.where(yb[pick] == 1, train.CLASSES.index('falling'), train.CLASSES.index('other_normal')))
    elif a.kind == 'hgb' and (a.hgb_iter, a.hgb_leaves, a.hgb_lr) != (300, 15, 0.05):
        from sklearn.ensemble import HistGradientBoostingClassifier
        model = HistGradientBoostingClassifier(max_iter=a.hgb_iter, learning_rate=a.hgb_lr, max_leaf_nodes=a.hgb_leaves,
                                               l2_regularization=1.0, class_weight='balanced',
                                               random_state=train.SEED).fit(x, y, sample_weight=weights)
    else:
        model = train.fit_model(a.kind, x, y, weights)
    import pickle
    (out / 'model.pkl').write_bytes(pickle.dumps(model))
    if a.kind == 'mlp':
        (out / 'train-info.json').write_text(json.dumps({'args': vars(a) | {'out': str(a.out)}, 'stats': stats}, indent=1), encoding='utf-8')
        manifest.unlink()
        print(json.dumps({'done': str(out), 'windows': int(len(y))}))
        return
    exported = train.export_model(model, {'falling': 0.90}, 'browser')
    if a.features == 'v2':
        exported['schema'] = 'visionai.action_model.v2'
    check = x[:: max(1, len(x) // 300)]
    drift = float(np.abs(train.exported_proba(exported, check) - train.full_proba(model, check)).max())
    if drift > 1e-9:
        raise SystemExit(f'export drift {drift}')
    text = json.dumps(exported)
    (out / 'model.json').write_text(text, encoding='utf-8')
    info = dict(hard=hard, args={k: (str(v) if isinstance(v, Path) else v) for k, v in vars(a).items()}, stats=stats,
                skipped=dict(missing), train_clips=len(clips), windows=int(len(y)),
                falling_windows=int((y == train.CLASSES.index('falling')).sum()),
                model_sha256=hashlib.sha256(text.encode()).hexdigest(), seconds=round(time.time() - t0, 1))
    (out / 'train-info.json').write_text(json.dumps(info, indent=1), encoding='utf-8')
    manifest.unlink()
    print(json.dumps(info))


if __name__ == '__main__':
    main()
