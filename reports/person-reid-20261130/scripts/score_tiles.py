"""OSNet scores in the e2e video: S4 enrolment-segment crops vs every person in the 3x2 / 2x2 segments."""
import sys

import cv2
import numpy as np
import onnxruntime as ort

REPO, VIDEO, REID = sys.argv[1:4]
det = ort.InferenceSession(f"{REPO}/public/models/coco/model.onnx", providers=["CPUExecutionProvider"])
reid = ort.InferenceSession(REID, providers=["CPUExecutionProvider"])
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


def people(frame):
    h, w = frame.shape[:2]
    s = 640 / max(h, w)
    canvas = np.full((640, 640, 3), 114, np.uint8)
    canvas[:round(h * s), :round(w * s)] = cv2.resize(frame, (round(w * s), round(h * s)))
    out = det.run(None, {"images": canvas[:, :, ::-1].astype(np.float32).transpose(2, 0, 1)[None] / 255})[0][0]
    keep = np.where(out[4] > 0.4)[0]
    boxes = []
    for i in keep[np.argsort(-out[4][keep])]:
        cx, cy, bw, bh = out[:4, i] / s
        b = (max(0, cx - bw / 2), max(0, cy - bh / 2), min(w, cx + bw / 2), min(h, cy + bh / 2))
        if all(max(0, min(b[2], c[2]) - max(b[0], c[0])) * max(0, min(b[3], c[3]) - max(b[1], c[1])) < 0.5 * (b[2] - b[0]) * (b[3] - b[1]) for c in boxes):
            boxes.append(b)
    return boxes


def embed(frame, b):
    x1, y1, x2, y2 = (int(round(v)) for v in b)
    crop = cv2.resize(frame[y1:y2, x1:x2], (128, 256))[:, :, ::-1].astype(np.float32) / 255
    v = reid.run(None, {"crops": ((crop - MEAN) / STD).transpose(2, 0, 1)[None]})[0][0]
    return v / np.linalg.norm(v)


cap = cv2.VideoCapture(VIDEO)
grab = lambda t: (cap.set(cv2.CAP_PROP_POS_FRAMES, int(t * 10)), cap.read()[1])[1]
gallery = []
for t in np.arange(12, 24, 1.2):
    f = grab(t)
    bs = people(f)
    if len(bs) == 1:
        gallery.append(embed(f, bs[0]))
gallery = np.array(gallery)
print("gallery", len(gallery))


def tile_name(seg, b):
    cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
    if seg == "2x2":
        return ["s4", "s1", "s2", "s3"][int(cy // 480) * 2 + int(cx // 640)]
    return ["s4", "s1a", "s2a", "s3", "s1b", "s2b"][int(cy // 480) * 3 + min(2, int(cx // 426))]


for seg, times in (("2x2", np.arange(36, 64, 2.0)), ("3x2", np.arange(66, 94, 2.0))):
    scores = {}
    for t in times:
        f = grab(t)
        for b in people(f):
            mine = embed(f, b)
            scores.setdefault(tile_name(seg, b), []).append(float((gallery @ mine).max()))
    for k, v in sorted(scores.items()):
        print(seg, k, "n", len(v), "median", round(float(np.median(v)), 3), "max", round(max(v), 3), "share>=0.80", round(float(np.mean(np.array(v) >= 0.8)), 2))
