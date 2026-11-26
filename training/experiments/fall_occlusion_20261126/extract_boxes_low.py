"""COCO person boxes at the 3 Hz pose times, keeping low-score boxes too.

Same model and preprocessing as training/extract_person_boxes.py (the
dashboard's YOLO26s, letterbox 640, NMS 0.45), but every person box with score
>= 0.15 is kept (up to 20). The dashboard threshold (0.35) is applied later, so
the same file serves both the normal track and "re-localisation": accepting a
low-score box only near where the person was before they were hidden.

    python training/experiments/fall_occlusion_20261126/extract_boxes_low.py \
        --manifest behavior-dataset/manifests-sealed/occluded.jsonl \
        --poses datasets/prepared/pose-actions/poses-3hz-occ --out datasets/prepared/pose-actions/boxes-3hz-occ
"""
from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
from training import extract_person_boxes as epb  # noqa: E402

LOW = 0.15
MAX_BOXES = 20
_session = None


def decode(out, scale, pad_x, pad_y, w, h):
    pred = out[0]
    scores = pred[4]
    cand = []
    for i in np.flatnonzero(scores >= LOW):
        cx, cy, bw, bh = pred[0, i], pred[1, i], pred[2, i], pred[3, i]
        x1, y1 = max(0.0, (cx - bw / 2 - pad_x) / scale), max(0.0, (cy - bh / 2 - pad_y) / scale)
        x2, y2 = min(w, (cx + bw / 2 - pad_x) / scale), min(h, (cy + bh / 2 - pad_y) / scale)
        if x2 > x1 and y2 > y1:
            cand.append([float(x1), float(y1), float(x2), float(y2), float(scores[i])])
    cand.sort(key=lambda b: -b[4])
    kept = []
    for b in cand[:400]:
        if len(kept) >= MAX_BOXES:
            break
        if all(epb.iou(b, k) <= epb.NMS for k in kept):
            kept.append(b)
    return kept


def work(job):
    sample_id, media, pose_path, out_path, sequential = job
    global _session
    import cv2
    import onnxruntime as ort
    if _session is None:
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        _session = ort.InferenceSession(str(epb.MODEL), options)
    cap = cv2.VideoCapture(media)
    if pose_path.startswith("fps="):
        fps = float(pose_path[4:])
        duration = cap.get(cv2.CAP_PROP_FRAME_COUNT) / max(cap.get(cv2.CAP_PROP_FPS), 1e-6)
        t = np.arange(0.0, max(duration - 1e-3, 0.0), 1.0 / fps)
    else:
        with np.load(pose_path) as d:
            t = d["t"].astype(np.float64)
    boxes = np.full((len(t), MAX_BOXES, 5), -1.0, dtype=np.float32)

    def detect(i, frame):
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        x, scale, px, py = epb.letterbox(rgb)
        found = decode(_session.run(None, {"images": x})[0], scale, px, py, rgb.shape[1], rgb.shape[0])
        if found:
            boxes[i, :len(found)] = np.array(found, dtype=np.float32)

    if sequential and pose_path.startswith("fps="):
        # Decode in order and keep, for each sample time, the frame index nearest to it
        # (round(t * fps)); seeking per sample re-decodes from a keyframe every time.
        src_fps = max(cap.get(cv2.CAP_PROP_FPS), 1e-6)
        wanted = {}
        for i, at in enumerate(t):
            wanted.setdefault(int(round(at * src_fps)), []).append(i)
        last = max(wanted) if wanted else -1
        index = 0
        while index <= last and cap.grab():
            if index in wanted:
                ok, frame = cap.retrieve()
                if ok:
                    for i in wanted[index]:
                        detect(i, frame)
            index += 1
    else:
        for i, at in enumerate(t):
            cap.set(cv2.CAP_PROP_POS_MSEC, at * 1000.0)
            ok, frame = cap.read()
            if ok:
                detect(i, frame)
    cap.release()
    np.savez_compressed(out_path, t=t, boxes=boxes)
    return sample_id


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--manifest", type=Path, required=True)
    p.add_argument("--poses", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--fps", type=float, default=0.0, help="sample at this rate instead of the pose times")
    p.add_argument("--sequential", action="store_true", help="with --fps: decode in order instead of seeking (much faster on long clips)")
    a = p.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    jobs = []
    for line in a.manifest.read_text().splitlines():
        r = json.loads(line)
        pose, out = a.poses / f"{r['sample_id']}.npz", a.out / f"{r['sample_id']}.npz"
        if (a.fps or pose.exists()) and not out.exists():
            jobs.append((r["sample_id"], r["media_path"], f"fps={a.fps}" if a.fps else str(pose), str(out), a.sequential))
    with ProcessPoolExecutor(a.workers) as pool:
        for n, _ in enumerate(pool.map(work, jobs), 1):
            if n % 50 == 0:
                print(json.dumps({"done": n, "of": len(jobs)}), flush=True)
    print(json.dumps({"clips": len(jobs), "done": len(jobs)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
