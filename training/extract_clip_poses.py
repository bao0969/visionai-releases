"""Extract two-person MediaPipe skeletons from every clip of behavior-dataset manifests.

Runs the shipped ``pose_landmarker_full.task`` (the model the dashboard already
runs, hash-checked) in VIDEO mode with up to two poses, sampled at a fixed rate
from the decoder's own timestamps. Poses are kept in two slots, each matched to
the slot whose hip centre was nearest in the last frame it was seen, so one
person stays in one slot through the clip as long as the two do not cross.

One ``<sample_id>.npz`` per clip: ``kp`` float32 [F, 2, 33, 3] with x, y in
source pixels and MediaPipe visibility; ``present`` bool [F, 2]; ``t`` seconds;
``width``/``height``. A clip that cannot be decoded is listed in the summary,
never replaced by zeros.

Usage:
    python training/extract_clip_poses.py --manifest behavior-dataset/manifests/sphar.jsonl \
        --out datasets/prepared/pose-actions/poses --workers 4
"""
from __future__ import annotations

import argparse
import json
import math
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

from training.extract_action_pose import POSE_MODEL_SHA256
from training.mmaction_candidate import digest_file

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_POSE_MODEL = ROOT / "public/models/pose/pose_landmarker_full.task"
SLOTS = 2
HIPS = (23, 24)
SHOULDERS = (11, 12)


def body_center(landmarks: np.ndarray) -> np.ndarray:
    """Hip midpoint, or shoulder midpoint when the hips are not visible."""
    for pair in (HIPS, SHOULDERS):
        joints = landmarks[list(pair)]
        if (joints[:, 2] >= 0.3).all():
            return joints[:, :2].mean(axis=0)
    return landmarks[:, :2].mean(axis=0)


def assign_slots(people: list[np.ndarray], last_centers: list[np.ndarray | None]) -> list[int]:
    """Slot index for each detected pose (at most two), nearest last-seen centre first."""
    if not people:
        return []
    centers = [body_center(p) for p in people]
    if len(people) == 1:
        known = [i for i, c in enumerate(last_centers) if c is not None]
        if not known:
            return [0]
        return [min(known, key=lambda i: float(np.linalg.norm(centers[0] - last_centers[i])))]

    def cost(order):
        total = 0.0
        for person, slot in zip(range(2), order, strict=True):
            if last_centers[slot] is not None:
                total += float(np.linalg.norm(centers[person] - last_centers[slot]))
        return total

    return list(min(((0, 1), (1, 0)), key=cost))


def extract(job: dict) -> dict:
    import cv2
    import mediapipe as mp

    video, out = Path(job["video"]), Path(job["out"])
    started = time.perf_counter()
    if out.exists():
        return {"sample_id": job["sample_id"], "status": "exists"}
    cv2.setNumThreads(1)
    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        return {"sample_id": job["sample_id"], "status": "unreadable"}
    options = mp.tasks.vision.PoseLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=job["pose_model"]),
        running_mode=mp.tasks.vision.RunningMode.VIDEO, num_poses=SLOTS,
        min_pose_detection_confidence=0.5, min_pose_presence_confidence=0.5, min_tracking_confidence=0.5)
    landmarker = mp.tasks.vision.PoseLandmarker.create_from_options(options)
    step = 1.0 / job["fps"]
    kp, present, times = [], [], []
    last_centers: list[np.ndarray | None] = [None] * SLOTS
    next_t, previous_ms, width, height = 0.0, -1.0, None, None
    try:
        while True:
            if not cap.grab():
                break
            t_ms = cap.get(cv2.CAP_PROP_POS_MSEC)
            if not math.isfinite(t_ms) or t_ms <= previous_ms:
                return {"sample_id": job["sample_id"], "status": "bad_timestamps"}
            previous_ms = t_ms
            if t_ms / 1000 + 1e-6 < next_t:
                continue
            next_t += step * max(1, math.floor((t_ms / 1000 - next_t) / step) + 1)
            ok, bgr = cap.retrieve()
            if not ok:
                break
            height, width = bgr.shape[:2]
            rgb = np.ascontiguousarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
            result = landmarker.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), int(t_ms))
            people = [np.array([[j.x * width, j.y * height, float(j.visibility or 0.0)] for j in pose],
                               dtype=np.float32) for pose in result.pose_landmarks[:SLOTS]]
            frame = np.zeros((SLOTS, 33, 3), dtype=np.float32)
            seen = np.zeros(SLOTS, dtype=bool)
            for person, slot in zip(people, assign_slots(people, last_centers), strict=True):
                frame[slot], seen[slot] = person, True
                last_centers[slot] = body_center(person)
            kp.append(frame)
            present.append(seen)
            times.append(t_ms / 1000)
    finally:
        cap.release()
        landmarker.close()
    if not kp:
        return {"sample_id": job["sample_id"], "status": "no_frames"}
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.stem + ".part.npz")
    np.savez_compressed(tmp, kp=np.stack(kp), present=np.stack(present), t=np.array(times, dtype=np.float32),
                        width=width, height=height)
    tmp.replace(out)
    frames = len(kp)
    return {"sample_id": job["sample_id"], "status": "ok", "frames": frames,
            "pose_frames": int(np.stack(present).any(axis=1).sum()),
            "seconds": round(time.perf_counter() - started, 2)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, action="append", required=True)
    parser.add_argument("--root", type=Path, default=ROOT, help="directory the manifests' media_path is relative to")
    parser.add_argument("--out", type=Path, default=ROOT / "datasets/prepared/pose-actions/poses")
    parser.add_argument("--pose-model", type=Path, default=DEFAULT_POSE_MODEL)
    parser.add_argument("--fps", type=float, default=10.0)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--only", type=Path, help="file of sample_ids to extract (one per line)")
    args = parser.parse_args(argv)
    if digest_file(args.pose_model) != POSE_MODEL_SHA256:
        parser.error("pose model does not match the shipped MediaPipe Full asset")
    only = set(args.only.read_text(encoding="utf-8").split()) if args.only else None
    jobs = []
    for manifest in args.manifest:
        for line in manifest.read_text(encoding="utf-8").splitlines():
            if line.strip():
                record = json.loads(line)
                if only is not None and record["sample_id"] not in only:
                    continue
                jobs.append({"sample_id": record["sample_id"], "video": str(args.root / record["media_path"]),
                             "out": str(args.out / f"{record['sample_id']}.npz"),
                             "pose_model": str(args.pose_model), "fps": args.fps})
    results = []
    with ProcessPoolExecutor(args.workers) as pool:
        for i, result in enumerate(pool.map(extract, jobs, chunksize=4), 1):
            results.append(result)
            if i % 100 == 0:
                print(json.dumps({"done": i, "of": len(jobs)}), flush=True)
    status: dict[str, int] = {}
    for result in results:
        status[result["status"]] = status.get(result["status"], 0) + 1
    failed = [r for r in results if r["status"] not in ("ok", "exists")]
    summary = {"clips": len(jobs), "status": status, "failed": failed, "fps": args.fps,
               "pose_model_sha256": POSE_MODEL_SHA256, "slots": SLOTS}
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "extract-summary.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    print(json.dumps({k: summary[k] for k in ("clips", "status")}))
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())
