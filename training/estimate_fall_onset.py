"""Estimate when the fall starts in unlabelled fall clips, from the pose stream.

Used only for train/val clips of sources without frame labels (Shreeya), so
that training windows before the fall are not labelled "falling" and windows
long after it are not either (see train_pose_action.window_label). Test clips
are never touched: the sealed test needs no onset (clip-level scoring).

Onset = start of the sampled interval with the fastest downward movement of the
hip centre relative to body height, combined with torso rotation towards
horizontal, minus a small lead. A clip with no usable skeleton gets
`trainable: false` instead of a guessed label.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

LEAD_S = 0.3


def estimate(kp: np.ndarray, present: np.ndarray, t: np.ndarray) -> float | None:
    best, best_onset = 0.0, None
    for slot in range(kp.shape[1]):
        ok = present[:, slot] & (kp[:, slot, [11, 12, 23, 24], 2] >= 0.3).all(axis=1)
        idx = np.flatnonzero(ok)
        if len(idx) < 3:
            continue
        p = kp[idx, slot]
        hip = p[:, [23, 24], :2].mean(axis=1)
        sh = p[:, [11, 12], :2].mean(axis=1)
        vis = p[:, :, 2] >= 0.3
        ys = np.where(vis, p[:, :, 1], np.nan)
        xs = np.where(vis, p[:, :, 0], np.nan)
        extent = np.nanmax(np.stack([np.nanmax(ys, 1) - np.nanmin(ys, 1), np.nanmax(xs, 1) - np.nanmin(xs, 1)]), axis=0)
        scale = max(float(np.nanmedian(extent)), 1.0)
        tilt = np.degrees(np.arccos(np.clip(-(sh[:, 1] - hip[:, 1]) / np.maximum(np.linalg.norm(sh - hip, axis=1), 1e-6), -1, 1)))
        tt = t[idx]
        for i in range(len(idx) - 1):
            dt = tt[i + 1] - tt[i]
            if dt <= 0 or dt > 1.5:
                continue
            drop = (hip[i + 1, 1] - hip[i, 1]) / scale / dt
            rot = max(0.0, tilt[i + 1] - tilt[i]) / 90 / dt
            score = max(drop, 0.0) + rot
            if score > best:
                best, best_onset = score, float(tt[i])
    return None if best_onset is None or best < 0.15 else max(0.0, best_onset - LEAD_S)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=Path("behavior-dataset/manifests-sealed/shreeya.jsonl"))
    parser.add_argument("--poses", type=Path, default=Path("datasets/prepared/pose-actions/poses-3hz"))
    args = parser.parse_args(argv)
    rows = [json.loads(line) for line in args.manifest.read_text(encoding="utf-8").splitlines() if line.strip()]
    done = skipped = 0
    for row in rows:
        if row["split"] not in ("train", "val") or row.get("visionai_label") != "falling":
            continue
        path = args.poses / f"{row['sample_id']}.npz"
        onset = None
        if path.exists():
            with np.load(path) as d:
                onset = estimate(d["kp"].astype(np.float64), d["present"], d["t"].astype(np.float64))
        if onset is None:
            row["trainable"] = False
            skipped += 1
        else:
            row["first_fall_s"] = round(onset, 3)
            row["onset"] = "estimated-from-pose"
            done += 1
    args.manifest.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    print(json.dumps({"estimated": done, "no_skeleton_not_trained": skipped}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
