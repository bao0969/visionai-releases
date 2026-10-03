"""Score the production knife and COCO detectors on OD-WeaponDetection.

Sohas (pistol, smartphone, knife, purse, bill, card held in hand, video
surveillance style) and Knife_detection (knives, photographed). Neither source is
in knife-v1's training data (Open Images V7 + Simuletic CCTV knife).

Frames are first resized to 960 px wide, as the dashboard does before inference,
then letterboxed exactly like app/vision-base.ts. Raw candidates are kept down to
a 0.10 floor so thresholds can be swept afterwards.

Usage:

    python training/handheld_objects_extract.py <repo> <OD-WeaponDetection dir> <out.jsonl> [workers]
    python training/handheld_objects_score.py <out.jsonl> [iou]

Pipeline check: the same decode on knife-v1's own Open Images test split gives
TP 60 / FP 23 / FN 51 at conf >= 0.25, matching reports/knife-model-benchmark.md.
Results of the 2026-10-03 run: reports/recognition-audit-20261003.md.
"""
from __future__ import annotations

import json
import sys
import xml.etree.ElementTree as ET
from multiprocessing import Pool
from pathlib import Path

import cv2
import numpy as np

REPO = Path(sys.argv[1])
ROOT = Path(sys.argv[2])
OUT = Path(sys.argv[3])
WORKERS = int(sys.argv[4]) if len(sys.argv) > 4 else 4
SOHAS_CLASSES = ['pistol', 'smartphone', 'knife', 'monedero', 'billete', 'tarjeta']
FLOOR = 0.10
_knife = None
_coco = None


def init():
    global _knife, _coco
    import onnxruntime as ort
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    _knife = ort.InferenceSession(str(REPO / 'public/models/knife/model.onnx'), opts, providers=['CPUExecutionProvider'])
    _coco = ort.InferenceSession(str(REPO / 'public/models/coco/model.onnx'), opts, providers=['CPUExecutionProvider'])


def iou(a, b):
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def run(session, bgr, size, class_ids):
    h, w = bgr.shape[:2]
    scale = min(size / w, size / h)
    dw, dh = round(w * scale), round(h * scale)
    px, py = (size - dw) // 2, (size - dh) // 2
    canvas = np.full((size, size, 3), 0x72, dtype=np.uint8)
    canvas[py:py + dh, px:px + dw] = cv2.resize(bgr, (dw, dh), interpolation=cv2.INTER_LINEAR)
    rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    out = session.run(None, {session.get_inputs()[0].name: np.transpose(rgb, (2, 0, 1))[None]})[0][0]
    results = {}
    for cls in class_ids:
        # argmax over the branch's allowlist: a single class per branch here,
        # matching decodeDetections(..., new Set([cls])).
        scores = out[4 + cls]
        idx = np.where(scores >= FLOOR)[0]
        boxes = []
        for i in idx:
            cx, cy, bw, bh = out[0, i], out[1, i], out[2, i], out[3, i]
            x1 = max(0.0, (cx - bw / 2 - px) / scale)
            y1 = max(0.0, (cy - bh / 2 - py) / scale)
            x2 = min(float(w), (cx + bw / 2 - px) / scale)
            y2 = min(float(h), (cy + bh / 2 - py) / scale)
            if x2 <= x1 or y2 <= y1:
                continue
            boxes.append(([round(float(x1), 1), round(float(y1), 1), round(float(x2), 1), round(float(y2), 1)],
                          round(float(scores[i]), 4)))
        boxes.sort(key=lambda item: -item[1])
        kept = []
        for box, score in boxes[:240]:
            if len(kept) >= 40:
                break
            if any(iou(k[0], box) > 0.45 for k in kept):
                continue
            kept.append((box, score))
        results[cls] = kept
    return results


def load_items():
    items = []
    sohas = ROOT / 'Weapons and similar handled objects/Sohas_weapon-Detection-YOLOv5/obj_train_data'
    for split in ('train', 'test'):
        for image in sorted((sohas / 'images' / split).iterdir()):
            label = sohas / 'labels' / split / (image.stem + '.txt')
            items.append(('sohas-' + split, str(image), str(label), 'yolo'))
    kd = ROOT / 'Knife_detection'
    for image in sorted((kd / 'Images').iterdir()):
        items.append(('knife_detection', str(image), str(kd / 'annotations' / (image.stem + '.xml')), 'voc'))
    return items


def read_gt(label, kind, w, h):
    gts = []
    if kind == 'yolo':
        if Path(label).exists():
            for line in Path(label).read_text().split('\n'):
                parts = line.split()
                if len(parts) != 5:
                    continue
                c, cx, cy, bw, bh = int(parts[0]), *map(float, parts[1:])
                gts.append((SOHAS_CLASSES[c], [(cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h]))
    else:
        root = ET.parse(label).getroot()
        sw = float(root.find('size/width').text)
        sh = float(root.find('size/height').text)
        for obj in root.findall('object'):
            b = obj.find('bndbox')
            box = [float(b.find(k).text) for k in ('xmin', 'ymin', 'xmax', 'ymax')]
            gts.append((obj.find('name').text, [box[0] * w / sw, box[1] * h / sh, box[2] * w / sw, box[3] * h / sh]))
    return gts


def process(item):
    split, image, label, kind = item
    bgr = cv2.imread(image)
    if bgr is None:
        return None
    h0, w0 = bgr.shape[:2]
    if w0 > 960:
        bgr = cv2.resize(bgr, (960, round(h0 * 960 / w0)), interpolation=cv2.INTER_AREA)
    h, w = bgr.shape[:2]
    gts = read_gt(label, kind, w, h)
    knives = run(_knife, bgr, 512, [0])[0]
    coco = run(_coco, bgr, 640, [0, 67])
    return {'split': split, 'image': Path(image).name, 'width': w, 'height': h,
            'gt': [{'cls': c, 'box': [round(v, 1) for v in b]} for c, b in gts],
            'knife': knives, 'person': [p for p in coco[0] if p[1] >= 0.30], 'phone': coco[67]}


def main():
    items = load_items()
    with Pool(WORKERS, initializer=init) as pool, OUT.open('w', encoding='utf-8') as fh:
        for done, rec in enumerate(pool.imap_unordered(process, items, chunksize=8), 1):
            if rec:
                fh.write(json.dumps(rec) + '\n')
            if done % 500 == 0:
                print(f'{done}/{len(items)}', flush=True)
    print('done', flush=True)


if __name__ == '__main__':
    main()
