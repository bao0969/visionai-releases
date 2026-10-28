"""Window features over two-slot MediaPipe skeletons, for the pose action candidate.

A window is ``WINDOW`` consecutive pose samples (2 s at the 10 Hz of
``extract_clip_poses.py``). Each person is described in body units: joints
relative to the hip centre, divided by the torso length, so the same movement
gives the same numbers whether the person is 60 or 600 pixels tall. On top of
the body shape and limb speeds come the signals the two danger classes need:
torso tilt and hip drop for a fall, and for two people their distance, how fast
it closes and how near one's hands or feet come to the other's body.

The more active person (fastest limbs) is described first. A person seen in
fewer than ``MIN_POSE_FRAMES`` samples is absent: zeros plus a flag, never an
invented skeleton. Pure numpy, so the same code can be ported to the browser.
"""
from __future__ import annotations

import numpy as np

WINDOW = 20
STRIDE = 5
MIN_WINDOW = 12
MIN_POSE_FRAMES = 10
VISIBLE = 0.3
# Nose, shoulders, elbows, wrists, hips, knees, ankles (MediaPipe indices).
JOINTS = (0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28)
LIMBS = (13, 14, 15, 16, 25, 26, 27, 28)
EXTREMITIES = (15, 16, 27, 28)
TARGETS = (0, 11, 12, 23, 24)
L_SH, R_SH, L_HIP, R_HIP = 11, 12, 23, 24

# MediaPipe left/right joint pairs, swapped when a skeleton is mirrored.
MIRROR_PAIRS = ((1, 4), (2, 5), (3, 6), (7, 8), (9, 10), (11, 12), (13, 14), (15, 16), (17, 18), (19, 20),
                (21, 22), (23, 24), (25, 26), (27, 28), (29, 30), (31, 32))

PERSON_FEATURES = 2 * 2 * len(JOINTS) + 2 * len(JOINTS) + 2 * len(LIMBS) + 5 + 4 + 5 + 2 + 1
PAIR_FEATURES = 8
FEATURES = 2 * PERSON_FEATURES + PAIR_FEATURES


def _fill(series: np.ndarray, valid: np.ndarray) -> np.ndarray:
    """Linear interpolation over invalid samples along axis 0 (edges held)."""
    idx = np.flatnonzero(valid)
    out = series.copy()
    if len(idx) == len(valid):
        return out
    flat = out.reshape(len(valid), -1)
    positions = np.arange(len(valid))
    for column in range(flat.shape[1]):
        flat[:, column] = np.interp(positions, idx, flat[idx, column])
    return flat.reshape(series.shape)


def _anchors_valid(kp: np.ndarray) -> np.ndarray:
    """A sample counts when both shoulders or both hips are visible."""
    vis = kp[:, :, 2]
    return ((vis[:, [L_SH, R_SH]] >= VISIBLE).all(axis=1)) | ((vis[:, [L_HIP, R_HIP]] >= VISIBLE).all(axis=1))


def _person_track(kp: np.ndarray, present: np.ndarray) -> dict | None:
    """Filled joints and body scale of one slot over one window, or None if absent."""
    valid = present & _anchors_valid(kp)
    if valid.sum() < min(MIN_POSE_FRAMES, len(valid)):
        return None
    xy = _fill(kp[:, :, :2].astype(np.float64), valid)
    vis = np.where(valid[:, None], kp[:, :, 2], 0.0)
    shoulder = xy[:, [L_SH, R_SH]].mean(axis=1)
    hip = xy[:, [L_HIP, R_HIP]].mean(axis=1)
    torso = np.linalg.norm(shoulder - hip, axis=1)[valid]
    height = (xy[:, JOINTS, 1].max(axis=1) - xy[:, JOINTS, 1].min(axis=1))[valid]
    # A torso seen end-on is short; the body height keeps the scale sane.
    scale = max(float(np.median(torso)), float(np.median(height)) / 3.0, 1.0)
    return {"xy": xy, "vis": vis, "valid": valid, "hip": hip, "shoulder": shoulder, "scale": scale}


def _activity(track: dict) -> float:
    rel = (track["xy"][:, LIMBS] - track["hip"][:, None]) / track["scale"]
    return float(np.linalg.norm(np.diff(rel, axis=0), axis=2).mean()) if len(rel) > 1 else 0.0


def _person_features(track: dict | None) -> np.ndarray:
    if track is None:
        return np.zeros(PERSON_FEATURES)
    xy, hip, scale = track["xy"], track["hip"], track["scale"]
    body = (xy[:, JOINTS] - hip[:, None]) / scale  # [W, 13, 2]
    absolute = xy[:, JOINTS] / scale
    speed = np.linalg.norm(np.diff(absolute, axis=0), axis=2) if len(xy) > 1 else np.zeros((1, len(JOINTS)))
    limb_rel = (xy[:, LIMBS] - hip[:, None]) / scale
    limb_speed = np.linalg.norm(np.diff(limb_rel, axis=0), axis=2) if len(xy) > 1 else np.zeros((1, len(LIMBS)))
    up = track["shoulder"] - hip
    # 0 upright, 1 horizontal, 2 upside down (image y grows downwards).
    tilt = np.arccos(np.clip(-up[:, 1] / np.maximum(np.linalg.norm(up, axis=1), 1e-6), -1, 1)) / (np.pi / 2)
    tilt_change = np.abs(np.diff(tilt)) if len(tilt) > 1 else np.zeros(1)
    hip_rel = (hip - hip[0]) / scale
    hip_speed = np.diff(hip_rel, axis=0) if len(hip_rel) > 1 else np.zeros((1, 2))
    extent = xy[:, JOINTS]
    width = np.maximum(extent[:, :, 0].max(axis=1) - extent[:, :, 0].min(axis=1), 1e-6)
    height = extent[:, :, 1].max(axis=1) - extent[:, :, 1].min(axis=1)
    aspect = np.log(np.maximum(height, 1e-6) / width)
    return np.concatenate([
        body.mean(axis=0).ravel(), body.std(axis=0).ravel(),
        speed.mean(axis=0), speed.max(axis=0),
        limb_speed.mean(axis=0), limb_speed.max(axis=0),
        [tilt.mean(), tilt.min(), tilt.max(), tilt[-1] - tilt[0], tilt_change.max()],
        [hip_rel[-1, 1], hip_rel[:, 1].max(), hip_speed[:, 1].max(), np.abs(hip_speed[:, 0]).mean()],
        [aspect.mean(), aspect.min(), aspect.max(), aspect[-1] - aspect[0], (height / scale).mean()],
        [track["vis"][:, JOINTS].mean(), track["valid"].mean()],
        [1.0],
    ])


def _pair_features(a: dict | None, b: dict | None) -> np.ndarray:
    if a is None or b is None:
        return np.zeros(PAIR_FEATURES)
    scale = (a["scale"] + b["scale"]) / 2
    centre = np.linalg.norm(a["hip"] - b["hip"], axis=1) / scale
    closing = -np.diff(centre) if len(centre) > 1 else np.zeros(1)
    reach = []
    for actor, other in ((a, b), (b, a)):
        ends = actor["xy"][:, EXTREMITIES]  # [W, 4, 2]
        targets = other["xy"][:, TARGETS]  # [W, 5, 2]
        reach.append(np.linalg.norm(ends[:, :, None] - targets[:, None], axis=3).min(axis=(1, 2)) / scale)
    reach = np.minimum(*reach)
    reach_closing = -np.diff(reach) if len(reach) > 1 else np.zeros(1)
    return np.array([centre.mean(), centre.min(), centre[-1] - centre[0], closing.max(),
                     reach.min(), reach.mean(), reach_closing.max(), 1.0])


def window_features(kp: np.ndarray, present: np.ndarray) -> np.ndarray | None:
    """Feature vector of one window ([W, 2, 33, 3] joints, [W, 2] presence), None without a person."""
    tracks = [_person_track(kp[:, slot], present[:, slot]) for slot in range(kp.shape[1])]
    people = sorted((t for t in tracks if t is not None), key=_activity, reverse=True)
    if not people:
        return None
    first = people[0]
    second = people[1] if len(people) > 1 else None
    return np.concatenate([_person_features(first), _person_features(second), _pair_features(first, second)])


def mirror(kp: np.ndarray, width: float) -> np.ndarray:
    """The same skeletons filmed in a mirror: x flipped, left and right joints swapped."""
    flipped = kp.copy()
    flipped[..., 0] = width - kp[..., 0]
    for left, right in MIRROR_PAIRS:
        flipped[..., left, :], flipped[..., right, :] = flipped[..., right, :].copy(), flipped[..., left, :].copy()
    return flipped


def window_starts(frames: int) -> list[int]:
    """Start indices of the sliding windows of a clip; one short window for a short clip."""
    if frames < MIN_WINDOW:
        return []
    if frames <= WINDOW:
        return [0]
    starts = list(range(0, frames - WINDOW + 1, STRIDE))
    if starts[-1] != frames - WINDOW:
        starts.append(frames - WINDOW)
    return starts


def clip_windows(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> list[dict]:
    """Every scorable window of a clip with its time span and features."""
    windows = []
    for start in window_starts(len(kp)):
        end = min(start + WINDOW, len(kp))
        features = window_features(kp[start:end], present[start:end])
        if features is not None:
            windows.append({"start_s": float(t[start]), "end_s": float(t[end - 1]), "features": features})
    return windows
