"""Codex's "fast box" rule (person still in view), checked on our data at 10 and 5 Hz.

Rule as Codex described it (thresholds locked, not tuned here):
  - standing: >= 3 samples within 0.7 s whose box has height > 1.55 x width;
  - descent: a later box (within 1.5 s of the last standing sample; this window was
    not specified, 1.5 s is our reading) whose top dropped >= 40% of the standing
    height, whose bottom stayed within +/-20% of it, and whose width/height grew
    >= 19% over the standing box;
  - confirmation: one more such low box >= 0.2 s (and, our reading, <= 1 s) after
    the first; the event is the confirming sample;
  - fragments: the box may be merged with exactly one other detection that overlaps
    it horizontally; with two or more overlapping detections the sample is skipped.
Multi-person tracker with constant-velocity prediction (lost_track.track_all).

Data, each reported separately:
  EVIORA-HAR FV / OV (real, 45 falls + 45 ADL each; landing-based timing as in
  cadence_exp.py), 10 / 6.7 / 5 Hz;
  synthetic occlusion, held out (occ45 / occ60, 56 falls + 62 non-falls each), 10 / 5 Hz;
  unoccluded validation: CAUCAFall + GMDCSA-24 (falls, sitting low, lying down on
  purpose, other) and SPHAR (outdoor, many people), 10 / 5 Hz.
"""
import importlib.util
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
spec = importlib.util.spec_from_file_location("lt", "training/experiments/fall_occlusion_20261126/lost_track.py")
lt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lt)
from training import fall_box_candidate as fb  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS  # noqa: E402

STAND_RATIO, STAND_N, STAND_S = 1.55, 3, 0.7
DROP, BOTTOM, WIDEN, CONFIRM_S, WINDOW_S = 0.40, 0.20, 0.19, 0.2, 1.5
CONFIRM_MAX_S = 1.0  # not specified by Codex: the confirming low box must come within 1 s


def merged(box, others):
    """Union with exactly one horizontally overlapping other detection; None when two or more overlap."""
    over = [d for d in others if min(box[2], d[2]) - max(box[0], d[0]) > 0]
    if len(over) >= 2:
        return None
    if len(over) == 1:
        d = over[0]
        return [min(box[0], d[0]), min(box[1], d[1]), max(box[2], d[2]), max(box[3], d[3])]
    return box


def fast_event(t, seq, frames):
    """First confirmed event of one track: seq = {i: box}."""
    idx = sorted(seq)
    standing = [i for i in idx if (seq[i][3] - seq[i][1]) > STAND_RATIO * (seq[i][2] - seq[i][0])]
    for k, last in enumerate(standing):
        run = [i for i in standing[:k + 1] if t[last] - t[i] <= STAND_S]
        if len(run) < STAND_N:
            continue
        s = seq[last]
        hs, ws = s[3] - s[1], s[2] - s[0]
        first_low = None
        for i in idx:
            if i <= last:
                continue
            if first_low is None and t[i] - t[last] > WINDOW_S:
                break
            if first_low is not None and t[i] - first_low > CONFIRM_MAX_S:
                break
            others = [list(b[:4]) for b in frames[i] if b[4] >= 0.35 and not np.allclose(b[:4], seq[i])]
            box = merged(list(seq[i]), others)
            if box is None:
                continue
            h, w = box[3] - box[1], box[2] - box[0]
            low = ((box[1] - s[1]) >= DROP * hs and abs(box[3] - s[3]) <= BOTTOM * hs
                   and (w / max(h, 1.0)) >= (1 + WIDEN) * (ws / max(hs, 1.0)))
            if not low:
                continue
            if first_low is None:
                first_low = t[i]
            elif t[i] - first_low >= CONFIRM_S:
                return t[i]
    return None


def first_event(t, frames):
    best = None
    for _, seq in lt.track_all(t, frames, True).items():
        if len(seq) < STAND_N + 2:
            continue
        ev = fast_event(t, seq, frames)
        if ev is not None:
            best = ev if best is None else min(best, ev)
    return best


def score(groups, key, ev, fall, ref, lo, hi):
    g = groups[key]
    g["n"] += 1
    if ev is None:
        return
    g["prompted"] += 1
    if fall and ref is not None:
        g["lat"].append(round(ev - ref, 2))
        g["timely"] += int(lo <= ev - ref <= hi)


def main():
    out = {}
    G = lambda: defaultdict(lambda: {"n": 0, "prompted": 0, "timely": 0, "lat": []})  # noqa: E731
    # EVIORA (real)
    ev_rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/eviora.jsonl").read_text().splitlines()]
    for rate, step in (("10 Hz", 2), ("6.7 Hz", 3), ("5 Hz", 4)):
        groups = G()
        for r in ev_rows:
            e = np.load(Path("datasets/prepared/pose-actions/boxes-20hz-eviora") / f"{r['sample_id']}.npz")
            t, frames = e["t"].astype(np.float64)[::step], e["boxes"][::step]
            ev = first_event(t, frames)
            fall = r["visionai_label"] == "falling"
            key = f"{r['camera_view']} " + ("falls" if fall else f"ADL {r['source_label']}")
            score(groups, key, ev, fall, r.get("landing_s"), -1.5, 2.0)
        out[f"EVIORA {rate}"] = groups
    # Synthetic occlusion, held out
    occ = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/occluded.jsonl").read_text().splitlines()]
    val = [json.loads(line) for line in Path("work/occ/val-unoccluded.jsonl").read_text().splitlines()]

    def group_of(r):
        fall = FOLDER_TO_CLASS.get(r["visionai_label"]) == "falling"
        if fall:
            return "falls"
        if r["source"].startswith("sphar"):
            return "SPHAR outdoor (many people)"
        if r["source"] == "caucafall":
            return "sitting low" if r.get("source_label") == "Sit down" else f"CAUCAFall {r.get('source_label')}"
        labels = {s["label"] for s in r.get("segments") or []}
        return "lying down on purpose" if "sleeping" in labels else "sitting low" if "sitting" in labels else "other ADL"

    for rate, step in (("10 Hz", 1), ("5 Hz", 2)):
        for name, rows, root in (("synthetic occlusion", [r for r in occ if r["split"] == "val"], Path("datasets/prepared/pose-actions/boxes-10hz-occ")),
                                 ("unoccluded validation", val, Path("datasets/prepared/pose-actions/boxes-10hz-val"))):
            groups = G()
            for r in rows:
                p = root / f"{r['sample_id']}.npz"
                if not p.exists():
                    continue
                e = np.load(p)
                t, frames = e["t"].astype(np.float64)[::step], e["boxes"][::step]
                ev = first_event(t, frames)
                fall = FOLDER_TO_CLASS.get(r["visionai_label"]) == "falling"
                level = r.get("occlusion", {}).get("level", "")
                many = float(((frames[..., 4] >= 0.35).sum(axis=1) >= 2).mean()) >= 0.1
                for key in [f"{level} {group_of(r)}".strip()] + ([f"{level} non-falls with two or more people".strip()] if many and not fall else []):
                    score(groups, key, ev, fall, fb.onset_of(r), -0.5, 3.0)
            out[f"{name} {rate}"] = groups
    final = {}
    for name, groups in out.items():
        final[name] = {k: {"n": v["n"], "prompted": v["prompted"], "within_3s": v["timely"],
                           "median_latency_s": float(np.median(v["lat"])) if v["lat"] else None} for k, v in sorted(groups.items())}
        print(f"== {name}")
        for k, v in final[name].items():
            extra = f" within 3 s {v['within_3s']}, median {v['median_latency_s']}" if "falls" in k and "non-falls" not in k else ""
            print(f"   {k:55s} {v['prompted']}/{v['n']}{extra}", flush=True)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(final, indent=1))


if __name__ == "__main__":
    main()
