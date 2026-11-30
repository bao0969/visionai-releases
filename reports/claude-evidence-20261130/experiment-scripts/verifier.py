"""Second-stage fall verifier on COCO person-box trajectories (10 Hz), run when the v2 pose model confirms.

Box track: at the anchor time the box overlapping the person's skeleton best (largest box if no skeleton),
followed backwards through earlier samples by best IoU (nearest centre when no overlap), forwards up to the
anchor + delay the same way. Features use samples in [anchor - 3 s, anchor + delay] only.
"""
from __future__ import annotations

import numpy as np

WINDOW_S = 3.0
NAMES = (
    'drop05', 'drop10', 'drop_total', 'top_rate_max', 'centre_rate_max', 'descent_s', 'height_last', 'height_min',
    'aspect_last', 'aspect_gain', 'bottom_shift', 'bottom_rate_max', 'dx', 'missing_last1s', 'since_box_s',
    'others', 'samples', 'stand_ratio', 'width_gain', 'present',
)
FEATURES = len(NAMES)


def iou(a, b):
    x1, y1 = max(a[0], b[0]), max(a[1], b[1]); x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def _pick(row, ref):
    live = [b for b in row if b[4] > 0]
    if not live:
        return None
    best = max(live, key=lambda b: iou(b, ref))
    if iou(best, ref) > 0.05:
        return best
    rc = ((ref[0] + ref[2]) / 2, (ref[1] + ref[3]) / 2); rh = max(ref[3] - ref[1], 1.0)
    near = min(live, key=lambda b: np.hypot((b[0] + b[2]) / 2 - rc[0], (b[1] + b[3]) / 2 - rc[1]))
    if np.hypot((near[0] + near[2]) / 2 - rc[0], (near[1] + near[3]) / 2 - rc[1]) <= 0.6 * rh:
        return near
    return None


def track(t, boxes, anchor, delay, seed_box=None):
    """[(time, box)] of one person over [anchor-3, anchor+delay]; seed = box at the sample nearest the anchor."""
    idx = np.flatnonzero((t >= anchor - WINDOW_S - 1e-6) & (t <= anchor + delay + 1e-6))
    if not len(idx):
        return [], 0
    i0 = idx[np.argmin(np.abs(t[idx] - anchor))]
    live = [b for b in boxes[i0] if b[4] > 0]
    start = None
    if live:
        start = max(live, key=lambda b: iou(b, seed_box)) if seed_box is not None else max(live, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
        if seed_box is not None and iou(start, seed_box) < 0.05:
            start = max(live, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
    out = {}
    if start is not None:
        out[i0] = start
    ref = start
    for i in sorted(idx[idx < i0], reverse=True):
        if ref is None:
            break
        b = _pick(boxes[i], ref)
        if b is not None:
            out[i] = b; ref = b
    ref = start
    for i in sorted(idx[idx > i0]):
        if ref is None:
            break
        b = _pick(boxes[i], ref)
        if b is not None:
            out[i] = b; ref = b
    others = int(max((sum(1 for b in boxes[i] if b[4] > 0) for i in idx), default=0)) - 1
    return [(float(t[i]), out.get(i)) for i in idx], max(others, 0)


def features(t, boxes, anchor, delay=0.0, seed_box=None):
    seq, others = track(t, boxes, anchor, delay, seed_box)
    f = np.zeros(FEATURES)
    pts = [(tt, b) for tt, b in seq if b is not None]
    if len(pts) < 3:
        f[NAMES.index('samples')] = len(pts) / 10
        f[NAMES.index('since_box_s')] = (anchor + delay - pts[-1][0]) if pts else WINDOW_S
        f[NAMES.index('missing_last1s')] = 1.0
        return f
    tt = np.array([p[0] for p in pts]); B = np.array([p[1][:4] for p in pts], dtype=np.float64)
    top, bot = B[:, 1], B[:, 3]; h = np.maximum(bot - top, 1.0); w = np.maximum(B[:, 2] - B[:, 0], 1.0)
    early = tt <= tt[-1] - 0.8
    H0 = float(h[early].max()) if early.any() else float(h.max())
    cy = (top + bot) / 2; cx = (B[:, 0] + B[:, 2]) / 2
    top0 = float(top[early].min()) if early.any() else float(top[0])
    bot0 = float(np.median(bot[early])) if early.any() else float(bot[0])

    def drop_within(span):
        best = 0.0
        for i in range(len(tt)):
            j = np.searchsorted(tt, tt[i] + span + 1e-9, side='right')
            if j > i + 1:
                best = max(best, float((top[i + 1:j].max() - top[i]) / H0))
        return best

    def rate_max(v):
        if len(v) < 2:
            return 0.0
        return float(np.max(np.diff(v) / np.maximum(np.diff(tt), 1e-3)) / H0)

    # descent duration: from top 10% below its standing level to 50% below (or to the end)
    a = np.flatnonzero(top >= top0 + 0.1 * H0); b = np.flatnonzero(top >= top0 + 0.5 * H0)
    descent = float(tt[b[0]] - tt[a[0]]) if len(a) and len(b) and b[0] >= a[0] else (WINDOW_S if len(a) else 0.0)
    last1 = [p for p in seq if p[0] >= anchor + delay - 1.0]
    asp = np.log(w / h)
    f[:] = [
        drop_within(0.5), drop_within(1.0), float((top[-1] - top0) / H0), rate_max(top), rate_max(cy), descent,
        float(h[-1] / H0), float(h.min() / H0), float(asp[-1]), float(asp[-1] - asp[early].min() if early.any() else asp[-1] - asp[0]),
        float(np.abs(bot - bot0).max() / H0), rate_max(bot), float(np.abs(cx[-1] - cx[0]) / H0),
        float(np.mean([p[1] is None for p in last1])) if last1 else 1.0, float(anchor + delay - tt[-1]),
        float(others), len(pts) / 10, float((h[early] / w[early]).max()) if early.any() else float((h / w).max()),
        float(w[-1] / max(w[early].min() if early.any() else w[0], 1.0)), 1.0,
    ]
    return f
