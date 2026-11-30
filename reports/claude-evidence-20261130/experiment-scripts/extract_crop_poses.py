"""Re-extract clip skeletons the way the browser does: shipped COCO person detector -> square crop
(app/pose-shadow.ts poseCrop, pad 0.15) -> MediaPipe Full in IMAGE mode, one pose per crop
(app/pose-worker.ts) -> landmarks moved back to frame pixels. Same npz schema as
training/extract_clip_poses.py (kp [F,2,33,3], present [F,2], t, width, height), two slots kept by
nearest body centre. Output only under E:\\du-an-work\\fall-claude.

Usage: python -I -X utf8 extract_crop_poses.py --manifest M.jsonl --root DIR --out DIR [--fps 6] [--workers 8]"""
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
POSE_MODEL = REPO / 'public/models/pose/pose_landmarker_full.task'
COCO_MODEL = REPO / 'public/models/coco/model.onnx'
PERSON_THRESHOLD = 0.35          # COCO_PERSON_THRESHOLD, app/vision-base.ts
POSE_CROP_PAD = 0.15             # app/pose-shadow.ts
POSE_MIN_WIDTH_RATIO = 0.06
POSE_MIN_HEIGHT_PX = 48
SLOTS = 2


def pose_crop(box, fw, fh, pad=POSE_CROP_PAD):
    x1, y1, x2, y2 = box
    w, h = x2 - x1, y2 - y1
    side = min(min(fw, fh), math.ceil(max(w, h) * (1 + 2 * pad)))
    if max(w, h) > side:
        x = max(0, math.floor(x1 - w * pad)); y = max(0, math.floor(y1 - h * pad))
        return x, y, min(fw, math.ceil(x2 + w * pad)) - x, min(fh, math.ceil(y2 + h * pad)) - y
    x = max(0, min(math.floor((x1 + x2 - side) / 2), fw - side))
    y = max(0, min(math.floor((y1 + y2 - side) / 2), fh - side))
    return x, y, side, side


def select_targets(people, fw, fh, max_people=SLOTS):
    ok = []
    for p in people:
        x1, y1, x2, y2 = p['bbox']
        if x2 > x1 and y2 > y1 and x1 >= 0 and y1 >= 0 and x2 <= fw and y2 <= fh \
                and (x2 - x1) / fw >= POSE_MIN_WIDTH_RATIO and y2 - y1 >= POSE_MIN_HEIGHT_PX:
            ok.append(p)
    ok.sort(key=lambda p: (p['bbox'][2] - p['bbox'][0]) * (p['bbox'][3] - p['bbox'][1]), reverse=True)
    return ok[:max_people]


_state = {}


def _init():
    import cv2
    import mediapipe as mp
    import onnxruntime as ort
    cv2.setNumThreads(1)
    so = ort.SessionOptions(); so.intra_op_num_threads = 1; so.inter_op_num_threads = 1
    _state['det'] = ort.InferenceSession(str(COCO_MODEL), sess_options=so, providers=['CPUExecutionProvider'])
    _state['inp'] = _state['det'].get_inputs()[0].name
    opts = mp.tasks.vision.PoseLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=str(POSE_MODEL)),
        running_mode=mp.tasks.vision.RunningMode.IMAGE, num_poses=1)
    _state['pose'] = mp.tasks.vision.PoseLandmarker.create_from_options(opts)


def detect_people(bgr):
    import cv2
    from training.offline_coco_adapter import _letterbox, decode_detections, deduplicate_people
    h, w = bgr.shape[:2]
    canvas, scale, px, py = _letterbox(bgr, 640)
    rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    out = _state['det'].run(None, {_state['inp']: np.transpose(rgb, (2, 0, 1))[None]})[0][0]
    # fast prefilter on the person column before the reference decoder
    keep = np.where(out[4] >= PERSON_THRESHOLD)[0]
    if not len(keep):
        return []
    sub = out[:, keep]
    return deduplicate_people(decode_detections(sub, {0}, PERSON_THRESHOLD, scale, px, py, w, h))


def pose_on_crop(rgb_frame, crop):
    import cv2
    import mediapipe as mp
    x, y, cw, ch = crop
    if cw < 2 or ch < 2:
        return None
    tile = rgb_frame[y:y + ch, x:x + cw]
    side = max(cw, ch)
    padx, pady = (side - cw) / 2, (side - ch) / 2
    inside = min(side, 768); r = inside / side
    if cw != ch or r < 1:
        sq = np.zeros((inside, inside, 3), dtype=np.uint8)
        tw, th = max(1, round(cw * r)), max(1, round(ch * r))
        ox, oy = round(padx * r), round(pady * r)
        sq[oy:oy + th, ox:ox + tw] = cv2.resize(tile, (tw, th), interpolation=cv2.INTER_LINEAR)[:inside - oy, :inside - ox]
        tile = sq
    res = _state['pose'].detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(tile)))
    if not res.pose_landmarks or len(res.pose_landmarks[0]) < 33:
        return None
    return np.array([[x + j.x * side - padx, y + j.y * side - pady, float(j.visibility or 0.0)]
                     for j in res.pose_landmarks[0]], dtype=np.float32)


def extract(job):
    import cv2
    from training.extract_clip_poses import assign_slots, body_center
    if not _state:
        _init()
    video, out = Path(job['video']), Path(job['out'])
    if out.exists():
        return {'sample_id': job['sample_id'], 'status': 'exists'}
    t0 = time.perf_counter()
    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        return {'sample_id': job['sample_id'], 'status': 'unreadable'}
    step = 1.0 / job['fps']
    kp, present, times, boxes = [], [], [], []
    last = [None] * SLOTS
    next_t, prev_ms, W, H = 0.0, -1.0, None, None
    try:
        while True:
            if not cap.grab():
                break
            t_ms = cap.get(cv2.CAP_PROP_POS_MSEC)
            if not math.isfinite(t_ms) or t_ms <= prev_ms:
                return {'sample_id': job['sample_id'], 'status': 'bad_timestamps'}
            prev_ms = t_ms
            if t_ms / 1000 + 1e-6 < next_t:
                continue
            next_t += step * max(1, math.floor((t_ms / 1000 - next_t) / step) + 1)
            ok, bgr = cap.retrieve()
            if not ok:
                break
            H, W = bgr.shape[:2]
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            targets = select_targets(detect_people(bgr), W, H)
            people = []
            for tgt in targets:
                lm = pose_on_crop(rgb, pose_crop(tgt['bbox'], W, H))
                if lm is not None:
                    people.append(lm)
            frame = np.zeros((SLOTS, 33, 3), dtype=np.float32)
            seen = np.zeros(SLOTS, dtype=bool)
            for person, slot in zip(people, assign_slots(people, last), strict=True):
                frame[slot], seen[slot] = person, True
                last[slot] = body_center(person)
            kp.append(frame); present.append(seen); times.append(t_ms / 1000)
            boxes.append(len(targets))
    finally:
        cap.release()
    if not kp:
        return {'sample_id': job['sample_id'], 'status': 'no_frames'}
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.stem + '.part.npz')
    np.savez_compressed(tmp, kp=np.stack(kp), present=np.stack(present), t=np.array(times, dtype=np.float32),
                        width=W, height=H, person_boxes=np.array(boxes, dtype=np.int8))
    tmp.replace(out)
    pr = np.stack(present).any(axis=1)
    return {'sample_id': job['sample_id'], 'status': 'ok', 'frames': len(kp), 'pose_frames': int(pr.sum()),
            'box_frames': int((np.array(boxes) > 0).sum()), 'seconds': round(time.perf_counter() - t0, 2)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--manifest', type=Path, action='append', required=True)
    ap.add_argument('--root', type=Path, action='append', required=True, help='media root per manifest, same order')
    ap.add_argument('--out', type=Path, required=True)
    ap.add_argument('--fps', type=float, default=6.0)
    ap.add_argument('--workers', type=int, default=8)
    ap.add_argument('--only', help='comma-separated sample ids')
    a = ap.parse_args()
    only = set(a.only.split(',')) if a.only else None
    jobs = []
    for m, root in zip(a.manifest, a.root, strict=True):
        for line in m.read_text(encoding='utf-8').splitlines():
            if not line.strip():
                continue
            r = json.loads(line)
            if only and r['sample_id'] not in only:
                continue
            jobs.append({'sample_id': r['sample_id'], 'video': str(root / r['media_path']),
                         'out': str(a.out / f"{r['sample_id']}.npz"), 'fps': a.fps})
    a.out.mkdir(parents=True, exist_ok=True)
    log = (a.out.parent / f'{a.out.name}-extract.jsonl').open('a', encoding='utf-8')
    done, t0 = 0, time.time()
    with ProcessPoolExecutor(a.workers, initializer=_init) as ex:
        futs = [ex.submit(extract, j) for j in jobs]
        for f in as_completed(futs):
            try:
                res = f.result()
            except Exception as e:  # keep going; record the failure
                res = {'status': 'error', 'error': repr(e)[:300]}
            log.write(json.dumps(res) + '\n'); log.flush()
            done += 1
            if done % 100 == 0 or done == len(jobs):
                print(json.dumps({'done': done, 'of': len(jobs), 'elapsed_s': round(time.time() - t0)}), flush=True)


if __name__ == '__main__':
    main()
