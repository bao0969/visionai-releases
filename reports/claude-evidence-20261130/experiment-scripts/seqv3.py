"""Action input v3 = v2 features (248) + the pose sequence of one person: the last SEQ_LEN pose runs of the
window, newest last, front-padded. Person = the slot whose v2 fall block has the larger 1 s drop (slot 0 on
a tie / when neither has a block). Per step (STEP=30): 13 joints relative to that sample's hip centre in
standing-torso units (26), body centre relative to the first usable sample (2), seconds before the window
end (1), usable flag (1). Unusable or padded steps are zeros except the time (padding: time 0, flag 0).
"""
from __future__ import annotations

import numpy as np

from training import pose_action_features as v1
from training import pose_action_features_v2 as v2

SEQ_LEN = 10
STEP = 30
FEATURES_V3 = v2.FEATURES_V2 + SEQ_LEN * STEP


def _scale(k):
    sh = k[:, [v1.L_SH, v1.R_SH], :2].mean(axis=1)
    hp = k[:, [v1.L_HIP, v1.R_HIP], :2].mean(axis=1)
    torso = np.linalg.norm(sh - hp, axis=1)
    j = k[:, v1.JOINTS, :2]
    height = j[:, :, 1].max(axis=1) - j[:, :, 1].min(axis=1)
    return max(float(np.max(torso)), float(np.max(height)) / 3.0, 1.0)


def person_slot(kp, present, t):
    best, slot = None, 0
    for s in range(kp.shape[1]):
        b = v2.slot_block(kp[:, s], present[:, s], t)
        if b is not None and (best is None or b[0] > best):
            best, slot = b[0], s
    return slot


def sequence(kp, present, t):
    kp = kp.astype(np.float64); t = t.astype(np.float64)
    s = person_slot(kp, present, t)
    k, p = kp[:, s], present[:, s]
    valid = p & v1._anchors_valid(k)
    out = np.zeros((SEQ_LEN, STEP))
    if not valid.any():
        return out.ravel()
    scale = _scale(k[valid])
    first = np.flatnonzero(valid)[0]
    c0 = (k[first, [v1.L_SH, v1.R_SH, v1.L_HIP, v1.R_HIP], :2]).mean(axis=0)
    end = t[-1]
    n = len(t)
    for r, i in enumerate(range(max(0, n - SEQ_LEN), n)):
        row = out[SEQ_LEN - min(n, SEQ_LEN) + r]
        row[28] = end - t[i]
        if not valid[i]:
            continue
        hip = k[i, [v1.L_HIP, v1.R_HIP], :2].mean(axis=0)
        row[:26] = ((k[i, v1.JOINTS, :2] - hip) / scale).ravel()
        centre = k[i, [v1.L_SH, v1.R_SH, v1.L_HIP, v1.R_HIP], :2].mean(axis=0)
        row[26:28] = (centre - c0) / scale
        row[29] = 1.0
    return out.ravel()


def window_features_v3(kp, present, t):
    f = v2.window_features_v2(kp, present, t)
    if f is None:
        return None
    return np.concatenate([f, sequence(kp, present, t)])


def clip_windows_v3(kp, present, t):
    windows = []
    for lo, hi in v1.window_spans(t):
        f = window_features_v3(kp[lo:hi], present[lo:hi], t[lo:hi])
        if f is not None:
            windows.append({'start_s': float(t[lo]), 'end_s': float(t[hi - 1]), 'features': f})
    return windows
