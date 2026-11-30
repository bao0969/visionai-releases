"""Shipped COCO person detector (public/models/coco/model.onnx, same letterbox/decode/dedup as the browser via
training/offline_coco_adapter.py) at a fixed rate over each clip. One npz per clip: t [F] seconds,
boxes [F, 4, 5] (x1, y1, x2, y2, score; zero rows when fewer people), width, height.
Usage: python -I -X utf8 extract_boxes.py --manifest M --root R [--manifest M2 --root R2] --out DIR [--fps 10]"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np

REPO = Path(r'E:\du-an')
sys.path.insert(0, str(REPO))
COCO_MODEL = REPO / 'public/models/coco/model.onnx'
THRESHOLD = 0.25
MAX_PEOPLE = 4
_s = {}


USE_DML = False


def _init():
    import cv2
    if USE_DML:
        sys.path.insert(0, str(Path(__file__).resolve().parent / 'ort-dml'))
    import onnxruntime as ort
    cv2.setNumThreads(1)
    so = ort.SessionOptions(); so.intra_op_num_threads = 1; so.inter_op_num_threads = 1
    providers = ['DmlExecutionProvider', 'CPUExecutionProvider'] if USE_DML else ['CPUExecutionProvider']
    _s['det'] = ort.InferenceSession(str(COCO_MODEL), sess_options=so, providers=providers)
    _s['inp'] = _s['det'].get_inputs()[0].name


def detect(bgr):
    import cv2
    from training.offline_coco_adapter import _letterbox, decode_detections, deduplicate_people
    h, w = bgr.shape[:2]
    canvas, scale, px, py = _letterbox(bgr, 640)
    rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    out = _s['det'].run(None, {_s['inp']: np.transpose(rgb, (2, 0, 1))[None]})[0][0]
    keep = np.where(out[4] >= THRESHOLD)[0]
    if not len(keep):
        return []
    return deduplicate_people(decode_detections(out[:, keep], {0}, THRESHOLD, scale, px, py, w, h))


def _set_and_init(dml):
    global USE_DML
    USE_DML = dml
    _init()


def extract(job):
    import cv2
    if not _s:
        _init()
    out = Path(job['out'])
    if out.exists():
        return {'sample_id': job['sample_id'], 'status': 'exists'}
    t0 = time.perf_counter()
    cap = cv2.VideoCapture(job['video'])
    if not cap.isOpened():
        return {'sample_id': job['sample_id'], 'status': 'unreadable'}
    step = 1.0 / job['fps']; next_t = 0.0; prev = -1.0
    ts, bx, W, H = [], [], 0, 0
    try:
        while True:
            if not cap.grab():
                break
            ms = cap.get(cv2.CAP_PROP_POS_MSEC)
            if not math.isfinite(ms) or ms <= prev:
                return {'sample_id': job['sample_id'], 'status': 'bad_timestamps'}
            prev = ms
            if ms / 1000 + 1e-6 < next_t:
                continue
            next_t += step * max(1, math.floor((ms / 1000 - next_t) / step) + 1)
            ok, bgr = cap.retrieve()
            if not ok:
                break
            H, W = bgr.shape[:2]
            people = sorted(detect(bgr), key=lambda p: p['score'], reverse=True)[:MAX_PEOPLE]
            row = np.zeros((MAX_PEOPLE, 5), dtype=np.float32)
            for i, p in enumerate(people):
                row[i, :4] = p['bbox']; row[i, 4] = p['score']
            ts.append(ms / 1000); bx.append(row)
    finally:
        cap.release()
    if not ts:
        return {'sample_id': job['sample_id'], 'status': 'no_frames'}
    tmp = out.with_name(out.stem + '.part.npz')
    np.savez_compressed(tmp, t=np.array(ts, dtype=np.float32), boxes=np.stack(bx), width=W, height=H)
    tmp.replace(out)
    return {'sample_id': job['sample_id'], 'status': 'ok', 'frames': len(ts), 'seconds': round(time.perf_counter() - t0, 2)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--manifest', type=Path, action='append', required=True)
    ap.add_argument('--root', type=Path, action='append', required=True)
    ap.add_argument('--out', type=Path, required=True)
    ap.add_argument('--fps', type=float, default=10.0)
    ap.add_argument('--workers', type=int, default=10)
    ap.add_argument('--splits', default='train,val')
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--dml', action='store_true')
    ap.add_argument('--only-file', type=Path, help='text file with one sample id per line')
    a = ap.parse_args()
    global USE_DML
    USE_DML = a.dml
    splits = set(a.splits.split(','))
    jobs = []
    for m, root in zip(a.manifest, a.root, strict=True):
        for line in m.read_text(encoding='utf-8').splitlines():
            if line.strip():
                r = json.loads(line)
                if r['split'] in splits:
                    jobs.append({'sample_id': r['sample_id'], 'video': str(root / r['media_path']),
                                 'out': str(a.out / f"{r['sample_id']}.npz"), 'fps': a.fps})
    if a.limit:
        jobs = jobs[:a.limit]
    a.out.mkdir(parents=True, exist_ok=True)
    log = (a.out.parent / f'{a.out.name}-extract.jsonl').open('a', encoding='utf-8')
    t0 = time.time(); done = 0
    if a.only_file:
        keep = set(a.only_file.read_text(encoding='utf-8').split())
        jobs = [j for j in jobs if j['sample_id'] in keep]
    with ProcessPoolExecutor(a.workers, initializer=_set_and_init, initargs=(USE_DML,)) as ex:
        for f in as_completed([ex.submit(extract, j) for j in jobs]):
            try:
                res = f.result()
            except Exception as e:
                res = {'status': 'error', 'error': repr(e)[:300]}
            log.write(json.dumps(res) + '\n'); log.flush(); done += 1
            if done % 200 == 0 or done == len(jobs):
                print(json.dumps({'done': done, 'of': len(jobs), 'elapsed_s': round(time.time() - t0)}), flush=True)


if __name__ == '__main__':
    main()
