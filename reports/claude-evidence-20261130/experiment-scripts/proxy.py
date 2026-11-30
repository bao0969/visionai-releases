"""Python proxy of the ActionShadow fall path for fast feature comparisons (validation only).

For every pose run where a slot has a skeleton, the window is that slot's last 3 s (nulls included)
with the other slot as partner, as lib/ai/action-shadow.ts builds it. A run 'flags' when the falling
probability >= threshold; an alarm needs two flagged runs <= 1.2 s apart and >= 0.3 s since the first
(the runtime's confirmation). The motion gate and the near-floor rule are NOT modelled.
Usage: python -I -X utf8 proxy.py --model runs/X/model.pkl --features v1|v2 [--replay R]"""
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

REPLAY = Path(r'E:\du-an-work\fall-study-90\hare-study\extension\validation-replay.jsonl')


def clip_arrays(clip):
    fr = clip['frames']
    n = len(fr)
    kp = np.zeros((n, 2, 33, 3)); present = np.zeros((n, 2), bool)
    t = np.array([f['captureTimeMs'] / 1000 for f in fr], dtype=np.float64)
    for i, f in enumerate(fr):
        for o in f['observations'][:2]:
            if o['skeleton'] is not None:
                kp[i, o['trackId']] = np.array(o['skeleton']); present[i, o['trackId']] = True
    return kp, present, t


def run_scores(model, feat_fn, kp, present, t, missing_s=0.0):
    out = []  # (t, p)
    fall = train.CLASSES.index('falling')
    for i in range(len(t)):
        lo = int(np.searchsorted(t, t[i] - v1.WINDOW_S + 1e-9, side='right'))
        best = None
        for s in (0, 1):
            if not present[i, s]:
                seen = np.flatnonzero(present[:i, s])
                if not missing_s or not len(seen) or t[i] - t[seen[-1]] > missing_s:
                    continue
            order = [s, 1 - s]
            f = feat_fn(kp[lo:i + 1][:, order], present[lo:i + 1][:, order], t[lo:i + 1])
            if f is None:
                continue
            p = float(train.full_proba(model, f[None])[0, fall])
            best = p if best is None else max(best, p)
        if best is not None:
            out.append((float(t[i]), best))
    return out


def alarms(series, thr):
    starts, since, last, open_last = [], None, None, None
    for tt, p in series:
        if p >= thr:
            if last is not None and tt - last <= 1.2:
                pass
            else:
                since = tt
            last = tt
            if tt - since >= 0.3 - 1e-9 and since != tt:
                if open_last is None or tt - open_last > 5:
                    starts.append(tt)
                open_last = tt
        else:
            since = last = None
    return starts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--model', type=Path, action='append', required=True)
    ap.add_argument('--features', action='append', required=True)
    ap.add_argument('--replay', type=Path, default=REPLAY)
    ap.add_argument('--missing-s', type=float, default=0.0, help='also score a slot up to this long after its pose vanished')
    a = ap.parse_args()
    clips = [json.loads(l) for l in a.replay.open(encoding='utf-8')]
    clips = [c for c in clips if c['split'] == 'val']
    arrays = [clip_arrays(c) for c in clips]
    for mp, fv in zip(a.model, a.features, strict=True):
        model = pickle.loads(mp.read_bytes())
        fn = v1.window_features if fv == 'v1' else fallv2.window_features_v2
        series = [run_scores(model, fn, *arr, missing_s=a.missing_s if fv == 'v2' else 0.0) for arr in arrays]
        line = []
        for thr in (0.5, 0.7, 0.8, 0.9, 0.95, 0.975, 0.99, 0.995):
            hit = timed = fa = neg = 0
            for c, s in zip(clips, series, strict=True):
                st = alarms(s, thr)
                if c['truth'] == 'falling':
                    if c['first_fall_s'] is not None:
                        timed += 1
                        hit += any(c['first_fall_s'] <= x <= c['first_fall_s'] + 3 for x in st)
                else:
                    neg += 1; fa += bool(st)
            line.append(f'{thr}:{hit}/{timed} fa{fa}/{neg}')
        print(mp.parent.name, fv, '  '.join(line), flush=True)


if __name__ == '__main__':
    main()
