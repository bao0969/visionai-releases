"""Action features v2 = v1 window features (pose_action_features.py, unchanged) + a fall block.

The fall block describes the window's recent vertical motion of one person and tolerates missing
poses. v1 drops a person usable in under half of the window's samples, which is exactly what happens
once a fallen person stops being detected; v2 keeps the window when the block has at least
FALL_MIN_VALID usable samples. The block of the slot with the larger 1 s drop is used (first slot on a
tie). Units are the standing torso length and real seconds.

Models trained on these features carry schema ``visionai.action_model.v2``; ``lib/ai/action-features.ts``
``actionWindowFeaturesV2`` is the port and ``tests/fixtures/action-features-v2-parity.json`` holds
windows computed here so ``lib/ai/action-features.test.ts`` keeps the two equal.
"""
from __future__ import annotations

import numpy as np

from training import pose_action_features as v1

FALL_MIN_VALID = 3
NOSE = 0
FALL_FEATURES = 18
FEATURES_V2 = v1.FEATURES + FALL_FEATURES
FALL_FEATURE_NAMES = (
    "drop_1s", "drop_rate_max", "drop_total", "drop_recent", "nose_drop", "tilt_last", "tilt_gain",
    "tilt_rate_max", "aspect_last", "aspect_gain", "dx", "valid_share", "valid_share_last_1s",
    "since_last_pose_s", "since_drop_s", "samples_div10", "last_sample_valid", "present",
)


def slot_block(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> np.ndarray | None:
    """kp [N, 33, 3] of one slot, present [N], t [N] seconds; None with too few usable samples."""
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
    scale = max(float(np.max(torso)), float(np.max(height)) / 3.0, 1.0)
    c = (sh[:, 1] + hp[:, 1]) / 2 / scale  # image y grows downwards: falling = increasing
    cx = (sh[:, 0] + hp[:, 0]) / 2 / scale
    up = sh - hp
    tilt = np.arccos(np.clip(-up[:, 1] / np.maximum(np.linalg.norm(up, axis=1), 1e-6), -1, 1)) / (np.pi / 2)
    aspect = np.log(np.maximum(height, 1e-6) / width)
    nose = np.where(k[:, NOSE, 2] >= v1.VISIBLE, k[:, NOSE, 1] / scale, c)
    n = len(tv)
    best, best_end, best_rate = 0.0, tv[-1], 0.0
    for i in range(n):
        for j in range(i + 1, n):
            span = tv[j] - tv[i]
            if span > 1.0 + 1e-9:
                break
            d = c[j] - c[i]
            if d > best:
                best, best_end = d, tv[j]
            if span > 0.05:
                best_rate = max(best_rate, d / span)
    end = float(t[-1])
    window = (tv >= tv[-1] - 1.5) & (tv <= tv[-1] - 0.4)
    ref = c[window].min() if window.any() else c[0]
    last_1s = t >= end - 1.0
    tilt_rate = np.abs(np.diff(tilt) / np.maximum(np.diff(tv), 1e-3)) if n > 1 else np.zeros(1)
    return np.array([
        best, best_rate, c[-1] - c.min(), c[-1] - ref, nose[-1] - nose.min(),
        tilt[-1], tilt[-1] - tilt.min(), float(tilt_rate.max()),
        aspect[-1], aspect[-1] - aspect.max(),
        float(np.abs(cx[-1] - cx[0])),
        float(valid.mean()), float(valid[last_1s].mean()) if last_1s.any() else 0.0,
        end - tv[-1], end - best_end,
        n / 10.0, float(valid[-1]), 1.0,
    ])


def fall_block(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> np.ndarray | None:
    blocks = [b for b in (slot_block(kp[:, s], present[:, s], t) for s in range(kp.shape[1])) if b is not None]
    return max(blocks, key=lambda b: b[0]) if blocks else None


def window_features_v2(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> np.ndarray | None:
    """v1 features (zeros when nobody passes v1's checks) + fall block (zeros when absent); None if both absent."""
    if len(t) < v1.MIN_SAMPLES or t[-1] - t[0] < v1.MIN_SPAN_S:
        return None
    base = v1.window_features(kp, present, t)
    fall = fall_block(kp.astype(np.float64), present, t.astype(np.float64))
    if base is None and fall is None:
        return None
    return np.concatenate([base if base is not None else np.zeros(v1.FEATURES),
                           fall if fall is not None else np.zeros(FALL_FEATURES)])


def clip_windows_v2(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> list[dict]:
    windows = []
    for lo, hi in v1.window_spans(t):
        features = window_features_v2(kp[lo:hi], present[lo:hi], t[lo:hi])
        if features is not None:
            windows.append({"start_s": float(t[lo]), "end_s": float(t[hi - 1]), "features": features})
    return windows
