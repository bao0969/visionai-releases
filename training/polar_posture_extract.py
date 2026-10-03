"""Run the production person detector and MediaPipe pose over POLAR.

Per ground-truth person: the matched COCO person box (production preprocessing,
decode, NMS, dedup), the box-heuristic posture, and 33 pose landmarks in frame
pixels from the same square crop the pose worker builds. Classification of the
landmarks is left to the TypeScript production function: score the output with
scripts/score-polar-posture.ts, which calls lib/ai/posture-fusion.ts itself.

Usage (mediapipe 0.10.21 needs numpy<2; use a separate venv, not the CI one):

    python training/polar_posture_extract.py <repo> <POLAR dir with images/ and
        Annotations/> <val|test> <out.jsonl> [workers] [limit]

POLAR is eye-level stock photography. Numbers from it are not CCTV accuracy.
Results of the 2026-10-03 run: reports/recognition-audit-20261003.md.
"""
from __future__ import annotations

import json
import math
import sys
from multiprocessing import Pool
from pathlib import Path

import cv2
import numpy as np

REPO = Path(sys.argv[1])
POLAR = Path(sys.argv[2])
SPLIT = sys.argv[3]
OUT = Path(sys.argv[4])
WORKERS = int(sys.argv[5]) if len(sys.argv) > 5 else 4

COCO_MODEL = REPO / 'public/models/coco/model.onnx'
POSE_MODEL = REPO / 'public/models/pose/pose_landmarker_full.task'
INPUT = 640
PERSON_THRESHOLD = 0.30
STANDING_RATIO = 2.3
MIN_WIDTH_RATIO = 0.06
POSE_CROP_PAD = 0.15
POSE_MIN_HEIGHT_PX = 48

_session = None
_landmarker = None


def init():
    global _session, _landmarker
    import onnxruntime as ort
    import mediapipe as mp  # noqa: F401
    from mediapipe.tasks import python as mpt
    from mediapipe.tasks.python import vision
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    _session = ort.InferenceSession(str(COCO_MODEL), opts, providers=['CPUExecutionProvider'])
    _landmarker = vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
        base_options=mpt.BaseOptions(model_asset_path=str(POSE_MODEL), delegate=mpt.BaseOptions.Delegate.CPU),
        running_mode=vision.RunningMode.IMAGE,
        num_poses=1,
    ))


def iou(a, b):
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def ios(a, b):
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    s = min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]))
    return inter / s if s > 0 else 0.0


def detect_people(bgr):
    h, w = bgr.shape[:2]
    scale = min(INPUT / w, INPUT / h)
    dw, dh = round(w * scale), round(h * scale)
    px, py = (INPUT - dw) // 2, (INPUT - dh) // 2
    canvas = np.full((INPUT, INPUT, 3), 0x72, dtype=np.uint8)
    canvas[py:py + dh, px:px + dw] = cv2.resize(bgr, (dw, dh), interpolation=cv2.INTER_LINEAR)
    rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    out = _session.run(None, {_session.get_inputs()[0].name: np.transpose(rgb, (2, 0, 1))[None]})[0][0]
    scores = out[4]  # person only: argmax over {0} is class 0's own score
    idx = np.where(scores >= PERSON_THRESHOLD)[0]
    boxes = []
    for i in idx:
        cx, cy, bw, bh = out[0, i], out[1, i], out[2, i], out[3, i]
        x1 = max(0.0, (cx - bw / 2 - px) / scale)
        y1 = max(0.0, (cy - bh / 2 - py) / scale)
        x2 = min(float(w), (cx + bw / 2 - px) / scale)
        y2 = min(float(h), (cy + bh / 2 - py) / scale)
        if x2 <= x1 or y2 <= y1:
            continue
        boxes.append(([float(x1), float(y1), float(x2), float(y2)], float(scores[i])))
    boxes.sort(key=lambda item: -item[1])
    kept = []
    for box, score in boxes[:240]:
        if len(kept) >= 40:
            break
        if any(iou(k[0], box) > 0.45 for k in kept):
            continue
        kept.append((box, score))
    dedup = []
    for box, score in kept:
        if any(iou(k[0], box) > 0.55 or ios(k[0], box) > 0.8 for k in dedup):
            continue
        dedup.append((box, score))
    return dedup


def box_posture(box, w, h):
    bw = max(1.0, box[2] - box[0])
    bh = max(1.0, box[3] - box[1])
    if bw / w < MIN_WIDTH_RATIO:
        return 'unknown'
    if box[0] <= w * 0.01 or box[1] <= h * 0.01 or box[2] >= w * 0.99 or box[3] >= h * 0.99:
        return 'unknown'
    return 'standing' if bh / bw >= STANDING_RATIO else 'sitting'


def pose_crop(box, w, h):
    bw, bh = box[2] - box[0], box[3] - box[1]
    side = min(min(w, h), math.ceil(max(bw, bh) * (1 + 2 * POSE_CROP_PAD)))
    x = max(0, min(math.floor((box[0] + box[2] - side) / 2), w - side))
    y = max(0, min(math.floor((box[1] + box[3] - side) / 2), h - side))
    return x, y, side


def prod_targetable(box, w, h):
    bw, bh = box[2] - box[0], box[3] - box[1]
    return (bw > 0 and bh > 0 and box[0] >= 0 and box[1] >= 0 and box[2] <= w and box[3] <= h
            and max(bw, bh) <= min(w, h) and bw / w >= MIN_WIDTH_RATIO and bh >= POSE_MIN_HEIGHT_PX)


def run_pose(rgb, x, y, side):
    import mediapipe as mp
    crop = np.ascontiguousarray(rgb[y:y + side, x:x + side])
    if crop.shape[0] < 2 or crop.shape[1] < 2:
        return None
    result = _landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=crop))
    if not result.pose_landmarks:
        return None
    pose = result.pose_landmarks[0]
    return [[round(x + p.x * side, 2), round(y + p.y * side, 2), round(float(p.visibility or 0.0), 4)] for p in pose]


def padded_square(rgb, box):
    """For people the production crop rule refuses (box taller than the frame is
    wide, common in portrait stock photos and impossible on a landscape camera),
    pad the image with the letterbox grey so the same square crop exists."""
    h, w = rgb.shape[:2]
    bw, bh = box[2] - box[0], box[3] - box[1]
    side = math.ceil(max(bw, bh) * (1 + 2 * POSE_CROP_PAD))
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    x0, y0 = math.floor(cx - side / 2), math.floor(cy - side / 2)
    pad = side
    padded = np.full((h + 2 * pad, w + 2 * pad, 3), 0x72, dtype=np.uint8)
    padded[pad:pad + h, pad:pad + w] = rgb
    return padded, x0 + pad, y0 + pad, side, pad


def process(name):
    image_path = POLAR / 'images' / SPLIT / name
    ann = json.loads((POLAR / 'Annotations' / SPLIT / (Path(name).stem + '.json')).read_text(encoding='utf-8'))
    bgr = cv2.imread(str(image_path))
    if bgr is None:
        return []
    h, w = bgr.shape[:2]
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    people = detect_people(bgr)
    records = []
    used = set()
    gts = []
    for person in ann['persons']:
        b = person['bndbox']
        gts.append(([b['xmin'], b['ymin'], b['xmax'], b['ymax']], [k for k, v in person['actions'].items() if v]))
    # greedy GT<->pred matching by IoU
    pairs = sorted(((iou(g[0], p[0]), gi, pi) for gi, g in enumerate(gts) for pi, p in enumerate(people)), reverse=True)
    match = {}
    for value, gi, pi in pairs:
        if value < 0.5:
            break
        if gi in match or pi in used:
            continue
        match[gi] = pi
        used.add(pi)
    for gi, (gbox, labels) in enumerate(gts):
        rec = {'split': SPLIT, 'image': name, 'width': w, 'height': h, 'gtBox': gbox, 'labels': labels,
               'people': len(people)}
        if gi not in match:
            rec['detected'] = False
            records.append(rec)
            continue
        box, score = people[match[gi]]
        rec.update({'detected': True, 'box': [round(v, 2) for v in box], 'score': round(score, 4),
                    'boxPosture': box_posture(box, w, h), 'targetable': prod_targetable(box, w, h)})
        bw, bh = box[2] - box[0], box[3] - box[1]
        if rec['targetable']:
            x, y, side = pose_crop(box, w, h)
            rec['landmarks'] = run_pose(rgb, x, y, side)
        elif bw > 0 and bh > 0:
            padded, x, y, side, pad = padded_square(rgb, box)
            lms = run_pose(padded, x, y, side)
            rec['landmarks'] = None if lms is None else [[p[0] - pad, p[1] - pad, p[2]] for p in lms]
        records.append(rec)
    return records


def main():
    names = sorted(p.name for p in (POLAR / 'images' / SPLIT).iterdir())
    limit = int(sys.argv[6]) if len(sys.argv) > 6 else 0
    if limit:
        names = names[:limit]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    done = 0
    with Pool(WORKERS, initializer=init) as pool, OUT.open('w', encoding='utf-8') as fh:
        for records in pool.imap_unordered(process, names, chunksize=8):
            for rec in records:
                fh.write(json.dumps(rec) + '\n')
            done += 1
            if done % 500 == 0:
                print(f'{SPLIT}: {done}/{len(names)}', flush=True)
    print(f'{SPLIT}: done {done}', flush=True)


if __name__ == '__main__':
    main()
