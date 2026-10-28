"""Window features over two-slot MediaPipe skeletons, for the pose action candidate.

A window is every pose sample in ``WINDOW_S`` seconds. Samples may be regular
(10 Hz offline extraction) or irregular (the dashboard's pose worker, roughly
2-3 Hz with back-off), so everything that moves is measured per second of real
time, never per sample. Each person is described in body units: joints relative
to the hip centre, divided by the torso length, so the same movement gives the
same numbers whether the person is 60 or 600 pixels tall. On top of the body
shape and limb speeds come the signals the two danger classes need: torso tilt
and hip drop for a fall, and for two people their distance, how fast it closes
and how near one's hands or feet come to the other's body.

The more active person (fastest limbs) is described first. A person with fewer
than ``MIN_SAMPLES`` usable samples, or usable in under half of the window's
samples, is absent: zeros plus a flag, never an invented skeleton.

``lib/ai/action-features.ts`` is a line-for-line port; a fixture written by
``train_pose_action.py --fixture`` keeps the two equal.
"""
from __future__ import annotations

import numpy as np

WINDOW_S = 3.0
STRIDE_S = 0.5
MIN_SAMPLES = 4
MIN_SPAN_S = 1.0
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


def _fill(series: np.ndarray, valid: np.ndarray, t: np.ndarray) -> np.ndarray:
    """Linear interpolation in time over invalid samples along axis 0 (edges held)."""
    idx = np.flatnonzero(valid)
    out = series.copy()
    if len(idx) == len(valid):
        return out
    flat = out.reshape(len(valid), -1)
    for column in range(flat.shape[1]):
        flat[:, column] = np.interp(t, t[idx], flat[idx, column])
    return flat.reshape(series.shape)


def _anchors_valid(kp: np.ndarray) -> np.ndarray:
    """A sample counts when both shoulders or both hips are visible."""
    vis = kp[:, :, 2]
    return ((vis[:, [L_SH, R_SH]] >= VISIBLE).all(axis=1)) | ((vis[:, [L_HIP, R_HIP]] >= VISIBLE).all(axis=1))


def _rate(values: np.ndarray, dt: np.ndarray) -> np.ndarray:
    """Per-second change between consecutive samples; one zero row for a single sample."""
    if len(values) < 2:
        return np.zeros((1, *values.shape[1:]))
    return np.diff(values, axis=0) / dt.reshape(-1, *([1] * (values.ndim - 1)))


def _person_track(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> dict | None:
    """Filled joints and body scale of one slot over one window, or None if absent."""
    valid = present & _anchors_valid(kp)
    if valid.sum() < MIN_SAMPLES or 2 * valid.sum() < len(valid):
        return None
    xy = _fill(kp[:, :, :2].astype(np.float64), valid, t)
    vis = np.where(valid[:, None], kp[:, :, 2], 0.0)
    shoulder = xy[:, [L_SH, R_SH]].mean(axis=1)
    hip = xy[:, [L_HIP, R_HIP]].mean(axis=1)
    torso = np.linalg.norm(shoulder - hip, axis=1)[valid]
    height = (xy[:, JOINTS, 1].max(axis=1) - xy[:, JOINTS, 1].min(axis=1))[valid]
    # A torso seen end-on is short; the body height keeps the scale sane.
    scale = max(float(np.median(torso)), float(np.median(height)) / 3.0, 1.0)
    return {"xy": xy, "vis": vis, "valid": valid, "hip": hip, "shoulder": shoulder, "scale": scale}


def _activity(track: dict, dt: np.ndarray) -> float:
    rel = (track["xy"][:, LIMBS] - track["hip"][:, None]) / track["scale"]
    return float(np.linalg.norm(_rate(rel, dt), axis=2).mean())


def _person_features(track: dict | None, dt: np.ndarray) -> np.ndarray:
    if track is None:
        return np.zeros(PERSON_FEATURES)
    xy, hip, scale = track["xy"], track["hip"], track["scale"]
    body = (xy[:, JOINTS] - hip[:, None]) / scale  # [N, 13, 2]
    speed = np.linalg.norm(_rate(xy[:, JOINTS] / scale, dt), axis=2)
    limb_speed = np.linalg.norm(_rate((xy[:, LIMBS] - hip[:, None]) / scale, dt), axis=2)
    up = track["shoulder"] - hip
    # 0 upright, 1 horizontal, 2 upside down (image y grows downwards).
    tilt = np.arccos(np.clip(-up[:, 1] / np.maximum(np.linalg.norm(up, axis=1), 1e-6), -1, 1)) / (np.pi / 2)
    tilt_rate = np.abs(_rate(tilt, dt))
    hip_rel = (hip - hip[0]) / scale
    hip_speed = _rate(hip_rel, dt)
    extent = xy[:, JOINTS]
    width = np.maximum(extent[:, :, 0].max(axis=1) - extent[:, :, 0].min(axis=1), 1e-6)
    height = extent[:, :, 1].max(axis=1) - extent[:, :, 1].min(axis=1)
    aspect = np.log(np.maximum(height, 1e-6) / width)
    return np.concatenate([
        body.mean(axis=0).ravel(), body.std(axis=0).ravel(),
        speed.mean(axis=0), speed.max(axis=0),
        limb_speed.mean(axis=0), limb_speed.max(axis=0),
        [tilt.mean(), tilt.min(), tilt.max(), tilt[-1] - tilt[0], tilt_rate.max()],
        [hip_rel[-1, 1], hip_rel[:, 1].max(), hip_speed[:, 1].max(), np.abs(hip_speed[:, 0]).mean()],
        [aspect.mean(), aspect.min(), aspect.max(), aspect[-1] - aspect[0], (height / scale).mean()],
        [track["vis"][:, JOINTS].mean(), track["valid"].mean()],
        [1.0],
    ])


def _pair_features(a: dict | None, b: dict | None, dt: np.ndarray) -> np.ndarray:
    if a is None or b is None:
        return np.zeros(PAIR_FEATURES)
    scale = (a["scale"] + b["scale"]) / 2
    centre = np.linalg.norm(a["hip"] - b["hip"], axis=1) / scale
    closing = -_rate(centre, dt)
    reach = []
    for actor, other in ((a, b), (b, a)):
        ends = actor["xy"][:, EXTREMITIES]  # [N, 4, 2]
        targets = other["xy"][:, TARGETS]  # [N, 5, 2]
        reach.append(np.linalg.norm(ends[:, :, None] - targets[:, None], axis=3).min(axis=(1, 2)) / scale)
    reach = np.minimum(*reach)
    reach_closing = -_rate(reach, dt)
    return np.array([centre.mean(), centre.min(), centre[-1] - centre[0], closing.max(),
                     reach.min(), reach.mean(), reach_closing.max(), 1.0])


def window_features(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> np.ndarray | None:
    """Features of one window: [N, 2, 33, 3] joints, [N, 2] presence, [N] seconds (increasing).

    None when nobody is usable or the samples span under ``MIN_SPAN_S``."""
    if len(t) < MIN_SAMPLES or t[-1] - t[0] < MIN_SPAN_S:
        return None
    # Float64 throughout, so a skeleton read back from JSON gives the same bits.
    kp, t = kp.astype(np.float64), t.astype(np.float64)
    dt = np.maximum(np.diff(t), 1e-3)
    tracks = [_person_track(kp[:, slot], present[:, slot], t) for slot in range(kp.shape[1])]
    people = sorted((x for x in tracks if x is not None), key=lambda x: _activity(x, dt), reverse=True)
    if not people:
        return None
    first = people[0]
    second = people[1] if len(people) > 1 else None
    return np.concatenate([_person_features(first, dt), _person_features(second, dt),
                           _pair_features(first, second, dt)])


def mirror(kp: np.ndarray, width: float) -> np.ndarray:
    """The same skeletons filmed in a mirror: x flipped, left and right joints swapped."""
    flipped = kp.copy()
    flipped[..., 0] = width - kp[..., 0]
    for left, right in MIRROR_PAIRS:
        flipped[..., left, :], flipped[..., right, :] = flipped[..., right, :].copy(), flipped[..., left, :].copy()
    return flipped


def window_spans(t: np.ndarray) -> list[tuple[int, int]]:
    """[lo, hi) sample ranges of the sliding windows.

    A window is every sample with ``end - WINDOW_S < t <= end``, as in the live
    shadow, where ``end`` is the newest sample. Ends step by ``STRIDE_S`` and the
    last one is the clip's last sample; a clip shorter than a window is one window."""
    if len(t) == 0:
        return []
    ends, end = [], min(float(t[0]) + WINDOW_S, float(t[-1]))
    while end < float(t[-1]) - 1e-9:
        ends.append(end)
        end += STRIDE_S
    ends.append(float(t[-1]))
    spans = []
    for end in ends:
        lo = int(np.searchsorted(t, end - WINDOW_S + 1e-9, side="right"))
        hi = int(np.searchsorted(t, end + 1e-9, side="right"))
        if hi > lo and (not spans or spans[-1] != (lo, hi)):
            spans.append((lo, hi))
    return spans


def clip_windows(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> list[dict]:
    """Every scorable window of a clip with its time span and features."""
    windows = []
    for lo, hi in window_spans(t):
        features = window_features(kp[lo:hi], present[lo:hi], t[lo:hi])
        if features is not None:
            windows.append({"start_s": float(t[lo]), "end_s": float(t[hi - 1]), "features": features})
    return windows


def browser_cadence(t: np.ndarray, rng: np.random.Generator, low_s: float = 0.33, high_s: float = 0.6) -> np.ndarray:
    """Indices of the samples a ~2-3 Hz pose worker would have measured.

    The dashboard asks for pose at most every 333 ms and waits longer when a run
    is slow, so gaps are drawn uniformly from [low_s, high_s] and each lands on
    the nearest extracted sample."""
    if len(t) == 0:
        return np.zeros(0, dtype=int)
    picks, at = [], float(t[0]) + rng.uniform(0, high_s - low_s)
    while at <= t[-1] + 1e-6:
        index = int(np.argmin(np.abs(t - at)))
        if not picks or index > picks[-1]:
            picks.append(index)
        at += rng.uniform(low_s, high_s)
    return np.array(picks, dtype=int)
