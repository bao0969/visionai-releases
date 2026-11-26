"""Pose check at rest for Codex's fast-box rule: are the hips held up off the floor?

Pipeline per clip: Codex's rule (fastbox_exp, thresholds unchanged) + "stays low"
with the locked T = 2 s (fastbox_persist_exp). For each candidate (tc) the shipped
MediaPipe pose model (pose_landmarker_full.task, IMAGE mode, one pose) runs on a
crop around the person's own box:
  - standing frames (the last standing sample and 0.2 / 0.4 s before) give the
    camera's "up" direction: the hip-to-shoulder vector of the 3D world landmarks
    (falls back to image up when no standing pose is found);
  - rest frames at tc + 0.5, 1.0, 1.5, 2.0 s give, along that up direction,
    hip height = hip midpoint above the lowest knee/ankle (metres), and the torso
    angle from up (degrees). Median over rest frames with a pose.
Kneeling, crouching and bending to pick something up keep the hips about a
thigh-length or more above the knees; a fallen person's hips are near the floor.
World landmarks are metric 3D, so this does not depend on the camera's viewpoint
the way the box shape did (fastbox_shape_exp).

Rule: the prompt is dropped when a pose is found in >= 2 rest frames and the
median hip height >= H. No pose (the person is hidden or pose fails) keeps the
prompt, and how often that happens is reported per group.
H is chosen on development data only (synthetic-occlusion train + unoccluded
CAUCAFall/GMDCSA train, 10 Hz) over H in {off, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5} m,
by the largest (falls within 3 s rate - non-fall prompt rate); ties go to the larger
H (fewer drops). Declared before any held-out set is scored. EVIORA has already been
looked at for box shape (not pose); it is reported as the real-video check, and
Pat2Echo (Codex) remains the independent one.
"""
import importlib.util
import json
import sys
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
spec = importlib.util.spec_from_file_location("pe", "training/experiments/fall_eviora_20261126/fastbox_persist_exp.py")
pe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pe)
fx, lt = pe.fx, pe.lt

T = 2.0
HS = (None, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5)
MODEL = "public/models/pose/pose_landmarker_full.task"
REST_AT = (0.5, 1.0, 1.5, 2.0)
STAND_BACK = (0.0, 0.2, 0.4)
HIPS, SHOULDERS, LOW = (23, 24), (11, 12), (25, 26, 27, 28)


def candidates(t, frames):
    """[(tc, standing time, {time: box})] for every confirmation that stays low."""
    out = {}
    for tid, seq in lt.track_all(t, frames, True).items():
        if len(seq) < fx.STAND_N + 2:
            continue
        for tc, st in pe.confirmations(t, seq, frames):
            if not pe.stays_low(t, seq, tc, st, T):
                continue
            ts = max(t[i] for i in seq if t[i] < tc and np.allclose(seq[i], st))
            key = (tid, round(float(tc), 3))
            if key in out and out[key][1] >= ts:
                continue  # one candidate per track and time: the latest standing sample
            boxes = {float(t[i]): [float(v) for v in seq[i]] for i in seq if ts - 0.6 <= t[i] <= tc + T + 1e-9}
            out[key] = (float(tc), float(ts), boxes)
    return sorted(out.values(), key=lambda c: c[0])


def box_at(boxes, at):
    k = min(boxes, key=lambda x: abs(x - at))
    return boxes[k]


def crop(frame, box):
    h, w = frame.shape[:2]
    bw, bh = box[2] - box[0], box[3] - box[1]
    m = 0.5 * max(bw, bh)
    x0, y0 = int(max(0, box[0] - m)), int(max(0, box[1] - m))
    x1, y1 = int(min(w, box[2] + m)), int(min(h, box[3] + m))
    return frame[y0:y1, x0:x1] if x1 - x0 >= 16 and y1 - y0 >= 16 else None


def world_pose(landmarker, cap, at, box):
    import cv2
    import mediapipe as mp
    cap.set(cv2.CAP_PROP_POS_MSEC, at * 1000.0)
    ok, bgr = cap.read()
    if not ok:
        return None
    c = crop(bgr, box)
    if c is None:
        return None
    img = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(c[:, :, ::-1]))
    res = landmarker.detect(img)
    if not res.pose_world_landmarks:
        return None
    return np.array([[p.x, p.y, p.z, p.visibility] for p in res.pose_world_landmarks[0]], dtype=np.float64)


def features(landmarker, cap, cand):
    tc, ts, boxes = cand
    ups = []
    for back in STAND_BACK:
        p = world_pose(landmarker, cap, ts - back, box_at(boxes, ts - back))
        if p is not None:
            v = p[list(SHOULDERS), :3].mean(0) - p[list(HIPS), :3].mean(0)
            if np.linalg.norm(v) > 1e-6:
                ups.append(v / np.linalg.norm(v))
    up = np.mean(ups, 0) if ups else np.array([0.0, -1.0, 0.0])
    up = up / np.linalg.norm(up)
    hip_h, torso = [], []
    for dt in REST_AT:
        p = world_pose(landmarker, cap, tc + dt, box_at(boxes, tc + dt))
        if p is None:
            continue
        hip = p[list(HIPS), :3].mean(0)
        low = min(float(p[j, :3] @ up) for j in LOW)
        hip_h.append(float(hip @ up) - low)
        v = p[list(SHOULDERS), :3].mean(0) - hip
        torso.append(float(np.degrees(np.arccos(np.clip(v @ up / max(np.linalg.norm(v), 1e-9), -1, 1)))))
    return {"standing_pose": len(ups), "rest_pose": len(hip_h),
            "hip_h": float(np.median(hip_h)) if hip_h else None, "torso_deg": float(np.median(torso)) if torso else None}


def clip_job(job):
    """(key, [(tc, features)]) for one clip at one rate."""
    import cv2
    import mediapipe as mp
    key, media, box_path, step = job
    e = np.load(box_path)
    t, frames = e["t"].astype(np.float64)[::step], e["boxes"][::step]
    cands = candidates(t, frames)
    if not cands:
        return key, []
    cv2.setNumThreads(1)
    opts = mp.tasks.vision.PoseLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=MODEL),
        running_mode=mp.tasks.vision.RunningMode.IMAGE, num_poses=1,
        min_pose_detection_confidence=0.5, min_pose_presence_confidence=0.5)
    out = []
    with mp.tasks.vision.PoseLandmarker.create_from_options(opts) as lm:
        cap = cv2.VideoCapture(media)
        for c in cands:
            out.append((c[0], features(lm, cap, c)))
        cap.release()
    return key, out


def kept(f, H):
    return H is None or not (f["rest_pose"] >= 2 and f["hip_h"] is not None and f["hip_h"] >= H)


def score(items, cache, step, Hs, eviora=False):
    gs = {H: defaultdict(lambda: {"n": 0, "prompted": 0, "timely": 0, "lat": [], "no_pose": 0}) for H in Hs}
    feats = defaultdict(list)
    for r, path in items:
        key = (r["sample_id"], step)
        if key not in cache:
            continue
        if eviora:
            fall = r["visionai_label"] == "falling"
            g, ref, lo, hi = f"{r['camera_view']} " + ("falls" if fall else f"ADL {r['source_label']}"), r.get("landing_s"), -1.5, 2.0
        else:
            fall = pe.FOLDER_TO_CLASS.get(r["visionai_label"]) == "falling"
            g = f"{r.get('occlusion', {}).get('level', '')} {pe.group_of(r)}".strip()
            ref, lo, hi = pe.fb.onset_of(r), -0.5, 3.0
        for tc, f in cache[key]:
            feats[g].append({k: (round(v, 3) if isinstance(v, float) else v) for k, v in f.items()})
        for H in Hs:
            evs = [tc + T for tc, f in cache[key] if kept(f, H)]
            x = gs[H][g]
            x["n"] += 1
            if not evs:
                continue
            ev = min(evs)
            x["prompted"] += 1
            x["no_pose"] += int(any(f["rest_pose"] < 2 for tc, f in cache[key] if tc + T == ev))
            if fall and ref is not None:
                x["lat"].append(round(ev - ref, 2))
                x["timely"] += int(lo <= ev - ref <= hi)
    res = {H: {k: {"n": v["n"], "prompted": v["prompted"], "within_3s": v["timely"], "prompted_without_pose": v["no_pose"],
                   "median_latency_s": float(np.median(v["lat"])) if v["lat"] else None} for k, v in sorted(g.items())} for H, g in gs.items()}
    return res, dict(feats)


def main():
    sets = pe.load_sets()
    ev_rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/eviora.jsonl").read_text().splitlines()]
    ev_items = [(r, Path("datasets/prepared/pose-actions/boxes-20hz-eviora") / f"{r['sample_id']}.npz") for r in ev_rows]
    jobs = []
    for name, items in sets.items():
        for step in ((1,) if name.startswith("dev") else (1, 2)):
            jobs += [((r["sample_id"], step), r["media_path"], str(p), step) for r, p in items if p.exists()]
    for step in (2, 3, 4):
        jobs += [((r["sample_id"], step), r["media_path"], str(p), step) for r, p in ev_items if p.exists()]
    jobs = list({j[0]: j for j in jobs}.values())
    cache = {}
    with ProcessPoolExecutor(4) as ex:
        for n, (key, res) in enumerate(ex.map(clip_job, jobs, chunksize=4)):
            cache[key] = res
            if n % 200 == 0:
                print(f"pose {n}/{len(jobs)}", flush=True)
    out = {"T": T, "dev": {}, "features": {}}
    dev = defaultdict(lambda: [0, 0, 0, 0])
    for name, items in sets.items():
        if name.startswith("dev"):
            res, feats = score(items, cache, 1, HS)
            out["features"][name] = feats
            for H, r in res.items():
                out["dev"][f"{name} H={H}"] = r
                for j, v in enumerate(pe.totals(r)):
                    dev[H][j] += v
    J = {H: dev[H][0] / dev[H][1] - dev[H][2] / dev[H][3] for H in HS}
    for H in HS:
        print(f"dev H={H}: falls within 3 s {dev[H][0]}/{dev[H][1]}, non-fall prompts {dev[H][2]}/{dev[H][3]}, J {J[H]:.3f}", flush=True)
    H = max(HS, key=lambda h: (round(J[h], 9), 9.0 if h is None else h))
    out["locked_H"] = H
    print(f"locked H = {H}", flush=True)
    for name, items in sets.items():
        if name.startswith("held out"):
            for step, rate in ((1, "10 Hz"), (2, "5 Hz")):
                res, feats = score(items, cache, step, (None, H))
                out[f"{name} {rate} (stays low only)"], out[f"{name} {rate}"] = res[None], res[H]
                out["features"][f"{name} {rate}"] = feats
    for step, rate in ((2, "10 Hz"), (3, "6.7 Hz"), (4, "5 Hz")):
        res, feats = score(ev_items, cache, step, (None, H), eviora=True)
        out[f"held out: EVIORA {rate} (stays low only)"], out[f"held out: EVIORA {rate}"] = res[None], res[H]
        out["features"][f"held out: EVIORA {rate}"] = feats
    for name in [k for k in out if k.startswith("held out")]:
        print("==", name)
        for k, v in out[name].items():
            print(f"   {k:50s} {v['prompted']}/{v['n']} (no pose {v['prompted_without_pose']})"
                  + (f" within 3 s {v['within_3s']}, median {v['median_latency_s']}" if k.endswith("falls") else ""), flush=True)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1, default=str))


if __name__ == "__main__":
    main()
