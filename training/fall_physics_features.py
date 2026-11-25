"""Fall-physics features of one window, appended to pose_action_features.

A fall is the body going from upright to low and tilted within about a
second. The general window features describe that only indirectly, and the
logistic model over them separated falls from lying down, bending into a car
or exercise poorly (clip AUROC 0.92 on the sealed-protocol validation). These
features measure it directly, per person, in body-height units so the camera
distance does not matter:

- largest torso rotation towards horizontal, and largest head and hip drop,
  between any two samples at most PAIR_S apart, with the speed of that drop;
- how far the visible body height shrank (now vs the tallest sample);
- the final pose: torso tilt, height/width ratio, head below hips or not;
- the share of samples that are "down" and the time from the most upright to
  the most collapsed sample.

`lib/ai/action-fall-physics.ts` is the TypeScript port; a fixture keeps them equal.
"""
from __future__ import annotations

import numpy as np

PAIR_S = 1.5
VISIBLE = 0.3
BODY = (0, 11, 12, 23, 24, 25, 26, 27, 28)
FALL_FEATURES = 14


def _person(kp: np.ndarray, present: np.ndarray, t: np.ndarray):
    ok = present & (kp[:, [11, 12, 23, 24], 2] >= VISIBLE).all(axis=1)
    idx = np.flatnonzero(ok)
    if len(idx) < 3:
        return None
    p = kp[idx].astype(np.float64)
    vis = p[:, BODY, 2] >= VISIBLE
    xs = np.where(vis, p[:, BODY, 0], np.nan)
    ys = np.where(vis, p[:, BODY, 1], np.nan)
    width = np.maximum(np.nanmax(xs, axis=1) - np.nanmin(xs, axis=1), 1.0)
    height = np.maximum(np.nanmax(ys, axis=1) - np.nanmin(ys, axis=1), 1.0)
    shoulder = p[:, [11, 12], :2].mean(axis=1)
    hip = p[:, [23, 24], :2].mean(axis=1)
    head = np.where((p[:, 0, 2] >= VISIBLE)[:, None], p[:, 0, :2], shoulder)
    up = shoulder - hip
    tilt = np.degrees(np.arccos(np.clip(-up[:, 1] / np.maximum(np.linalg.norm(up, axis=1), 1e-6), -1, 1))) / 90.0
    scale = max(float(np.max(np.maximum(height, width))), 1.0)
    return {"t": t[idx], "tilt": tilt, "head": head[:, 1] / scale, "hip": hip[:, 1] / scale,
            "height": height / scale, "aspect": np.log(height / width)}


def fall_features(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> np.ndarray:
    """14 features for one person slot over one window ([N, 33, 3], [N], [N])."""
    s = _person(kp, present, t)
    if s is None:
        return np.zeros(FALL_FEATURES)
    n = len(s["t"])
    rot = head_drop = hip_drop = speed = 0.0
    for i in range(n):
        for j in range(i + 1, n):
            dt = s["t"][j] - s["t"][i]
            if dt <= 0 or dt > PAIR_S + 1e-9:
                continue
            rot = max(rot, s["tilt"][j] - s["tilt"][i])
            hd = s["head"][j] - s["head"][i]
            head_drop = max(head_drop, hd)
            hip_drop = max(hip_drop, s["hip"][j] - s["hip"][i])
            speed = max(speed, hd / max(dt, 1e-3))
    tallest = int(np.argmax(s["height"]))
    lowest = int(np.argmin(s["height"]))
    down = (s["tilt"] >= 0.55) | (s["aspect"] <= 0.0)
    last = n - 1
    return np.array([
        rot, head_drop, hip_drop, min(speed, 5.0),
        s["height"][last] / max(s["height"][tallest], 1e-6), s["height"].min() / max(s["height"].max(), 1e-6),
        s["tilt"][last], s["aspect"][last], s["aspect"].max() - s["aspect"][last],
        float(s["head"][last] > s["hip"][last] - 0.05),
        float(down.mean()), float(down[last]),
        min(max(s["t"][lowest] - s["t"][tallest], -3.0), 3.0),
        1.0,
    ])
