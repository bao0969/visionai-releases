"""Pose-based fall-onset estimate for clip-level fall videos (training labels only, never evaluation).

onset = start of the steepest sustained drop of the hip/shoulder centre, scaled by the person's
standing torso length. Checked against clips that have a published onset.
Usage: python -I -X utf8 onset.py   (prints error stats on labelled clips)"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

TORSO = (11, 12, 23, 24)


def track_series(kp, present, t):
    """Main person (slot with most presence): time, torso-centre y, torso length; NaN when absent."""
    slot = int(present.sum(axis=0).argmax())
    pts = kp[:, slot, TORSO, :2].astype(float)
    vis = kp[:, slot, TORSO, 2] if kp.shape[-1] > 2 else np.ones(pts.shape[:2])
    ok = present[:, slot] & (vis.min(axis=1) > 0.2)
    y = np.where(ok, pts[:, :, 1].mean(axis=1), np.nan)
    sh = pts[:, :2].mean(axis=1)
    hp = pts[:, 2:].mean(axis=1)
    length = np.where(ok, np.linalg.norm(sh - hp, axis=1), np.nan)
    return t.astype(float), y, length


def estimate_onset(kp, present, t, horizon=1.0):
    t, y, length = track_series(kp, present, t)
    good = ~np.isnan(y)
    if good.sum() < 4:
        return None
    scale = np.nanpercentile(length, 75)
    if not scale or not np.isfinite(scale):
        return None
    tg, yg = t[good], y[good]
    best, best_i = 0.0, None
    for i in range(len(tg)):
        j = np.searchsorted(tg, tg[i] + horizon, side='right') - 1
        if j <= i:
            continue
        drop = (yg[j:j + 1].max() - yg[i]) / scale  # image y grows downward
        if drop > best:
            best, best_i = drop, i
    if best_i is None or best < 0.4:
        return None
    # onset: first sample from best_i backwards where the centre is still near its pre-fall level
    i = best_i
    while i > 0 and yg[i] - yg[i - 1] > 0.05 * scale and tg[best_i] - tg[i - 1] < 1.0:
        i -= 1
    return float(tg[i]), float(best)


def main():
    old = Path(r'E:\du-an\work\fall-local-20261127')
    rows = [json.loads(l) for l in (old / 'manifest.jsonl').read_text(encoding='utf-8').splitlines() if l.strip()]
    errs, none = {}, {}
    for r in rows:
        if r['visionai_label'] != 'falling' or r.get('first_fall_s') is None:
            continue
        p = old / 'poses' / f"{r['sample_id']}.npz"
        if not p.exists():
            continue
        z = np.load(p)
        est = estimate_onset(z['kp'], z['present'], z['t'])
        if est is None:
            none[r['source']] = none.get(r['source'], 0) + 1
            continue
        errs.setdefault(r['source'], []).append(est[0] - r['first_fall_s'])
    allv = np.concatenate([np.array(v) for v in errs.values()])
    for s, v in errs.items():
        v = np.array(v)
        print(f'{s:12s} n={len(v):3d} none={none.get(s, 0):2d} median err {np.median(v):+.2f}s  |err|<=1s {np.mean(np.abs(v) <= 1):.2f}  p90|err| {np.percentile(np.abs(v), 90):.2f}')
    print(f'ALL n={len(allv)} |err|<=0.5s {np.mean(np.abs(allv) <= .5):.2f} <=1s {np.mean(np.abs(allv) <= 1):.2f} median {np.median(allv):+.2f}')


if __name__ == '__main__':
    sys.exit(main())
