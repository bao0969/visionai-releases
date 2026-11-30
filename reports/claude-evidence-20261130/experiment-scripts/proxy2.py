"""Fast proxy: features computed once per (clip, pose run, slot), many models scored.
Reports, per model, the best validation operating point: most timed falls caught within 3 s with at most
MAX_FA false-alarm clips, using the runtime's 2-run confirmation (alarm when two runs <= 1.2 s apart,
>= 0.3 s since the first, both >= threshold), event merge 5 s, and scoring up to --missing-s after pose loss.
Usage: python -I -X utf8 proxy2.py --missing-s 1.2 runs/A runs/B ...  (each dir has model.pkl, features v2)"""
from __future__ import annotations

import argparse
import json
import pickle
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, r'E:\du-an')
sys.path.insert(0, str(Path(__file__).resolve().parent))
from training import pose_action_features as v1  # noqa: E402
from training import train_pose_action as train  # noqa: E402
import fallv2  # noqa: E402
from proxy import REPLAY, alarms, clip_arrays  # noqa: E402


def clip_features(kp, present, t, missing_s, fn):
    rows = []  # (run index, time, feature vector)
    for i in range(len(t)):
        lo = int(np.searchsorted(t, t[i] - v1.WINDOW_S + 1e-9, side='right'))
        for s in (0, 1):
            if not present[i, s]:
                seen = np.flatnonzero(present[:i, s])
                if not missing_s or not len(seen) or t[i] - t[seen[-1]] > missing_s:
                    continue
            order = [s, 1 - s]
            f = fn(kp[lo:i + 1][:, order], present[lo:i + 1][:, order], t[lo:i + 1])
            if f is not None:
                rows.append((i, float(t[i]), f))
    return rows


def series_for(model, rows):
    if not rows:
        return []
    p = train.full_proba(model, np.stack([r[2] for r in rows]))[:, train.CLASSES.index('falling')]
    best = {}
    for (i, tt, _), pp in zip(rows, p, strict=True):
        best[i] = max(best.get(i, (tt, 0.0)), (tt, float(pp)), key=lambda x: x[1])
    return [best[i] for i in sorted(best)]


def evaluate(clips, series, thresholds, max_fa):
    table = []
    for thr in thresholds:
        hit = fa = 0
        for c, s in zip(clips, series, strict=True):
            st = alarms(s, thr)
            if c['truth'] == 'falling':
                if c['first_fall_s'] is not None:
                    hit += any(c['first_fall_s'] <= x <= c['first_fall_s'] + 3 for x in st)
            else:
                fa += bool(st)
        table.append((thr, hit, fa))
    ok = [r for r in table if r[2] <= max_fa]
    return max(ok, key=lambda r: (r[1], -r[2], r[0])) if ok else None, table


def load_val(replay):
    clips = [json.loads(l) for l in replay.open(encoding='utf-8')]
    return [c for c in clips if c['split'] == 'val']


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('runs', nargs='+', type=Path)
    ap.add_argument('--missing-s', type=float, default=1.2)
    ap.add_argument('--max-fa', type=int, default=6)
    ap.add_argument('--replay', type=Path, default=REPLAY)
    ap.add_argument('--features', default='v2')
    a = ap.parse_args()
    clips = load_val(a.replay)
    import seqv3
    fn = {'v2': fallv2.window_features_v2, 'v3': seqv3.window_features_v3}.get(a.features, v1.window_features)
    feats = [clip_features(*clip_arrays(c), a.missing_s if a.features in ('v2', 'v3') else 0, fn) for c in clips]
    timed = sum(c['truth'] == 'falling' and c['first_fall_s'] is not None for c in clips)
    neg = sum(c['truth'] != 'falling' for c in clips)
    thresholds = np.round(np.r_[np.arange(0.5, 0.95, 0.025), np.arange(0.95, 0.999, 0.0025), 0.999, 0.9995, 0.9998, 0.9999, 0.99995, 0.99998, 0.99999, 0.999995, 0.999999], 6)
    class Ensemble:
        def __init__(self, ms):
            self.ms = ms
    def load(run):
        parts = str(run).split('+')
        ms = [pickle.loads((Path(x) / 'model.pkl').read_bytes()) for x in parts]
        return ms[0] if len(ms) == 1 else Ensemble(ms)
    _full = train.full_proba
    def full(model, X):
        return np.mean([_full(m, X) for m in model.ms], axis=0) if isinstance(model, Ensemble) else _full(model, X)
    train.full_proba = full
    for run in a.runs:
        model = load(run)
        series = [series_for(model, r) for r in feats]
        best, table = evaluate(clips, series, thresholds, a.max_fa)
        pts = {r[0]: r for r in table}
        show = '  '.join(f'{t}:{pts[t][1]}/{pts[t][2]}' for t in (0.9, 0.95, 0.975, 0.99) if t in pts)
        print(f'{run.name:28s} best(fa<={a.max_fa}): thr {best[0] if best else None} hit {best[1] if best else 0}/{timed}'
              f' fa {best[2] if best else "-"}/{neg}   | {show}', flush=True)


if __name__ == '__main__':
    main()
