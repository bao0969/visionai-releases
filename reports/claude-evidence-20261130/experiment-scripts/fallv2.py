"""Action features v2 = v1 features (unchanged, training/pose_action_features.py) + a fall block.

The fall block describes the window's *recent* vertical motion per person, tolerating missing poses:
v1 drops a person who is usable in under half of the window's samples (exactly what happens once a
fallen person stops being detected), v2 keeps the window when the fall block has at least
FALL_MIN_VALID usable samples. The block of the slot with the larger 1 s drop is used, so slot order
does not matter. Everything is in body units (standing torso length) and per real second.
"""
from __future__ import annotations

import numpy as np

from training import pose_action_features as v1

import os

# 'a': 18 fall features, block of the slot with the larger drop; 'b': own slot only + 3 collapse features.
VARIANT = os.environ.get('FALLV2_VARIANT', 'b')
FALL_MIN_VALID = 3
NOSE = 0
FALL_FEATURES = 18 if VARIANT == 'a' else 21
FEATURES_V2 = v1.FEATURES + FALL_FEATURES


def _slot_block(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> np.ndarray | None:
    """kp [N,33,3] one slot, present [N], t [N]. None when too few usable samples."""
    valid = present & v1._anchors_valid(kp)
    if valid.sum() < FALL_MIN_VALID:
        return None
    k = kp[valid].astype(np.float64)
    tv = t[valid].astype(np.float64)
    sh = k[:, [v1.L_SH, v1.R_SH], :2].mean(axis=1)
    hp = k[:, [v1.L_HIP, v1.R_HIP], :2].mean(axis=1)
    torso = np.linalg.norm(sh - hp, axis=1)
    joints = k[:, v1.JOINTS, :2]
    height = joints[:, :, 1].max(axis=1) - joints[:, :, 1].min(axis=1)
    width = np.maximum(joints[:, :, 0].max(axis=1) - joints[:, :, 0].min(axis=1), 1e-6)
    # Standing torso: the long end of what was seen, so a foreshortened lying torso does not shrink the unit.
    scale = max(float(np.max(torso)), float(np.max(height)) / 3.0, 1.0)
    c = (sh[:, 1] + hp[:, 1]) / 2 / scale          # image y grows downwards: falling = increasing
    cx = (sh[:, 0] + hp[:, 0]) / 2 / scale
    up = sh - hp
    tilt = np.arccos(np.clip(-up[:, 1] / np.maximum(np.linalg.norm(up, axis=1), 1e-6), -1, 1)) / (np.pi / 2)
    aspect = np.log(np.maximum(height, 1e-6) / width)
    nose_ok = k[:, NOSE, 2] >= v1.VISIBLE
    nose = np.where(nose_ok, k[:, NOSE, 1] / scale, c)
    n = len(tv)
    # steepest drop within 1 s, and when it ended
    best, best_end, best_rate = 0.0, tv[-1], 0.0
    for i in range(n):
        for j in range(i + 1, n):
            dtij = tv[j] - tv[i]
            if dtij > 1.0 + 1e-9:
                break
            d = c[j] - c[i]
            if d > best:
                best, best_end = d, tv[j]
            if dtij > 0.05:
                best_rate = max(best_rate, d / dtij)
    end = float(t[-1])
    recent = tv >= tv[-1] - 1.5
    early = tv <= tv[-1] - 0.4
    ref = c[early & recent].min() if (early & recent).any() else c[0]
    last_1s = (t >= end - 1.0)
    tilt_rate = np.abs(np.diff(tilt) / np.maximum(np.diff(tv), 1e-3)) if n > 1 else np.zeros(1)
    return np.array([
        best, best_rate, c[-1] - c.min(), c[-1] - ref, nose[-1] - nose.min(),
        tilt[-1], tilt[-1] - tilt.min(), float(tilt_rate.max()),
        aspect[-1], aspect[-1] - aspect.max(),
        float(np.abs(cx[-1] - cx[0])),
        float(valid.mean()), float(valid[last_1s].mean()) if last_1s.any() else 0.0,
        end - tv[-1], end - best_end,
        n / 10.0, float(present[-1] and valid[-1]),
    ] + ([] if VARIANT == 'a' else [
        # body collapse: vertical extent and torso length now vs the tallest seen in the window
        float(height[-1] / max(height.max(), 1e-6)), float(torso[-1] / max(torso.max(), 1e-6)),
        float((height.max() - height[-1]) / scale),
    ]) + [1.0])


OWN_SLOT = VARIANT != 'a'  # fall block of slot 0 only: the person being scored, as in lib/ai/action-shadow.ts


def fall_block(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> np.ndarray | None:
    if OWN_SLOT:
        return _slot_block(kp[:, 0], present[:, 0], t)
    blocks = [_slot_block(kp[:, s], present[:, s], t) for s in range(kp.shape[1])]
    blocks = [b for b in blocks if b is not None]
    if not blocks:
        return None
    return max(blocks, key=lambda b: b[0])


def window_features_v2(kp, present, t):
    if len(t) < v1.MIN_SAMPLES or t[-1] - t[0] < v1.MIN_SPAN_S:
        return None
    base = v1.window_features(kp, present, t)
    fall = fall_block(kp.astype(np.float64), present, t.astype(np.float64))
    if base is None and fall is None:
        return None
    return np.concatenate([base if base is not None else np.zeros(v1.FEATURES),
                           fall if fall is not None else np.zeros(FALL_FEATURES)])


DENSE = False


def dense_spans(t):
    """One window ending at every sample, as the live shadow scores (every pose run)."""
    spans = []
    for hi in range(1, len(t) + 1):
        lo = int(np.searchsorted(t, t[hi - 1] - v1.WINDOW_S + 1e-9, side='right'))
        spans.append((lo, hi))
    return spans


def clip_windows_v2(kp, present, t):
    windows = []
    for lo, hi in (dense_spans(t) if DENSE else v1.window_spans(t)):
        slots = [s for s in range(kp.shape[1]) if present[lo:hi, s].any()] if OWN_SLOT else [0]
        for s in slots:  # one window per person, that person first, as the live shadow scores each track
            order = [s] + [o for o in range(kp.shape[1]) if o != s]
            f = window_features_v2(kp[lo:hi][:, order], present[lo:hi][:, order], t[lo:hi])
            if f is not None:
                windows.append({'start_s': float(t[lo]), 'end_s': float(t[hi - 1]), 'features': f})
    return windows
