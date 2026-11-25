"""Person boxes from the shipped COCO detector at the pose samples' times.

The dashboard runs `public/models/coco/model.onnx` (YOLO26s, person class 0)
on every frame cycle, so a person box exists even when MediaPipe finds no
skeleton - often exactly when someone is lying on the floor. This writes those
boxes for each clip at the times of its 3 Hz pose samples, with the dashboard's
preprocessing (letterbox to 640, fill #727272, RGB / 255) and decoding
(score >= COCO_PERSON_THRESHOLD 0.35, NMS 0.45, app/vision-base.ts).

Output per clip: `<sample_id>.npz` with `t` [N] and `boxes` [N, K, 5]
(x1, y1, x2, y2, score in source pixels; rows of -1 are padding).

Usage:
    python -m training.extract_person_boxes --manifest behavior-dataset/manifests-sealed/gmdcsa24.jsonl \
        --splits train,val --out datasets/prepared/pose-actions/boxes-3hz
"""
from __future__ import annotations

import argparse
import json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

SIZE = 640
FILL = 0x72
THRESHOLD = 0.35
NMS = 0.45
MAX_BOXES = 10
MODEL = Path("public/models/coco/model.onnx")


def letterbox(frame_rgb: np.ndarray):
    import cv2
    h, w = frame_rgb.shape[:2]
    scale = min(SIZE / w, SIZE / h)
    dw, dh = round(w * scale), round(h * scale)
    pad_x, pad_y = (SIZE - dw) // 2, (SIZE - dh) // 2
    canvas = np.full((SIZE, SIZE, 3), FILL, dtype=np.uint8)
    canvas[pad_y:pad_y + dh, pad_x:pad_x + dw] = cv2.resize(frame_rgb, (dw, dh), interpolation=cv2.INTER_LINEAR)
    return canvas.transpose(2, 0, 1)[None].astype(np.float32) / 255.0, scale, pad_x, pad_y


def iou(a, b) -> float:
    x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    return inter / max(1e-6, (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)


def decode(out: np.ndarray, scale: float, pad_x: int, pad_y: int, w: int, h: int) -> list[list[float]]:
    pred = out[0]  # [84, 8400]
    scores = pred[4]
    keep = np.flatnonzero(scores >= THRESHOLD)
    cand = []
    for i in keep:
        cx, cy, bw, bh = pred[0, i], pred[1, i], pred[2, i], pred[3, i]
        x1 = max(0.0, (cx - bw / 2 - pad_x) / scale)
        y1 = max(0.0, (cy - bh / 2 - pad_y) / scale)
        x2 = min(w, (cx + bw / 2 - pad_x) / scale)
        y2 = min(h, (cy + bh / 2 - pad_y) / scale)
        if x2 > x1 and y2 > y1:
            cand.append([float(x1), float(y1), float(x2), float(y2), float(scores[i])])
    cand.sort(key=lambda b: -b[4])
    kept: list[list[float]] = []
    for b in cand[:240]:
        if len(kept) >= MAX_BOXES:
            break
        if all(iou(b, k) <= NMS for k in kept):
            kept.append(b)
    return kept


_session = None


def _work(job):
    sample_id, media, pose_path, out_path = job
    global _session
    import cv2
    import onnxruntime as ort
    if _session is None:
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        _session = ort.InferenceSession(str(MODEL), options)
    with np.load(pose_path) as d:
        t = d["t"].astype(np.float64)
    cap = cv2.VideoCapture(media)
    boxes = np.full((len(t), MAX_BOXES, 5), -1.0, dtype=np.float32)
    for i, at in enumerate(t):
        cap.set(cv2.CAP_PROP_POS_MSEC, at * 1000.0)
        ok, frame = cap.read()
        if not ok:
            continue
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        x, scale, px, py = letterbox(rgb)
        found = decode(_session.run(None, {"images": x})[0], scale, px, py, rgb.shape[1], rgb.shape[0])
        if found:
            boxes[i, :len(found)] = np.array(found, dtype=np.float32)
    cap.release()
    np.savez_compressed(out_path, t=t, boxes=boxes)
    return sample_id


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, action="append", required=True)
    parser.add_argument("--poses", type=Path, default=Path("datasets/prepared/pose-actions/poses-3hz"))
    parser.add_argument("--out", type=Path, default=Path("datasets/prepared/pose-actions/boxes-3hz"))
    parser.add_argument("--splits", default="train,val")
    parser.add_argument("--workers", type=int, default=3)
    args = parser.parse_args(argv)
    splits = set(args.splits.split(","))
    args.out.mkdir(parents=True, exist_ok=True)
    jobs = []
    for manifest in args.manifest:
        for line in manifest.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            pose = args.poses / f"{row['sample_id']}.npz"
            out = args.out / f"{row['sample_id']}.npz"
            if row.get("split") in splits and pose.exists() and not out.exists():
                jobs.append((row["sample_id"], row["media_path"], str(pose), str(out)))
    done = 0
    with ProcessPoolExecutor(args.workers) as pool:
        for _ in pool.map(_work, jobs, chunksize=4):
            done += 1
            if done % 100 == 0:
                print(json.dumps({"done": done, "of": len(jobs)}), flush=True)
    print(json.dumps({"clips": len(jobs), "done": done}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
