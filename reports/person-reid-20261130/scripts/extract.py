"""Extract OSNet-AIN embeddings of the main person in each GMDCSA-24 clip.

Person boxes come from the app's own COCO detector (public/models/coco/model.onnx);
crops are preprocessed exactly as app/reid-worker.ts does (bilinear 128x256, RGB,
ImageNet mean/std). Output: embeddings.npz (one row per sampled frame).
"""
import json
import sys

import cv2
import numpy as np
import onnxruntime as ort

REPO = sys.argv[1]           # repo with public/models/coco/model.onnx
DATA = sys.argv[2]           # D:/du-an (behavior-dataset/)
REID = sys.argv[3]           # osnet onnx
OUT = sys.argv[4]

det = ort.InferenceSession(f"{REPO}/public/models/coco/model.onnx", providers=["CPUExecutionProvider"])
reid = ort.InferenceSession(REID, providers=["CPUExecutionProvider"])
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


def person_box(frame):
    h, w = frame.shape[:2]
    s = 640 / max(h, w)
    nh, nw = round(h * s), round(w * s)
    canvas = np.full((640, 640, 3), 114, np.uint8)
    canvas[:nh, :nw] = cv2.resize(frame, (nw, nh))
    x = canvas[:, :, ::-1].astype(np.float32).transpose(2, 0, 1)[None] / 255
    out = det.run(None, {"images": x})[0][0]  # 84 x 8400
    scores = out[4]
    i = int(np.argmax(scores))
    if scores[i] < 0.4:
        return None
    cx, cy, bw, bh = out[:4, i] / s
    return max(0, cx - bw / 2), max(0, cy - bh / 2), min(w, cx + bw / 2), min(h, cy + bh / 2), float(scores[i])


def embed(frame, box):
    x1, y1, x2, y2 = (int(round(v)) for v in box[:4])
    crop = frame[y1:y2, x1:x2]
    if crop.shape[0] < 40 or crop.shape[1] < 16:
        return None
    crop = cv2.resize(crop, (128, 256), interpolation=cv2.INTER_LINEAR)[:, :, ::-1].astype(np.float32) / 255
    crop = ((crop - MEAN) / STD).transpose(2, 0, 1)[None]
    v = reid.run(None, {"crops": crop})[0][0]
    return v / np.linalg.norm(v)


rows = [json.loads(line) for line in open(f"{DATA}/behavior-dataset/manifests/gmdcsa24.jsonl", encoding="utf-8")]
vecs, clips, subjects, times = [], [], [], []
for n, row in enumerate(rows):
    cap = cv2.VideoCapture(f"{DATA}/{row['media_path']}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 25
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    step = max(1, int(fps * 0.5))
    for f in range(0, total, step)[:16]:
        cap.set(cv2.CAP_PROP_POS_FRAMES, f)
        ok, frame = cap.read()
        if not ok:
            break
        box = person_box(frame)
        if not box:
            continue
        v = embed(frame, box)
        if v is None:
            continue
        vecs.append(v)
        clips.append(row["sample_id"])
        subjects.append(row["session_id"])
        times.append(f / fps)
    cap.release()
    print(n, row["sample_id"], len(vecs), flush=True)

np.savez(OUT, vecs=np.array(vecs, np.float32), clips=np.array(clips), subjects=np.array(subjects), times=np.array(times))
