"""Stress test of the "fully out of sight" prompt on unoccluded validation clips.

Multi-person: a greedy IoU tracker (detections >= 0.35, IoU >= 0.3, a track is
dropped after 6 s unseen), one prompt monitor per track. A detection of anyone
near the place cancels a prompt. Variants:
  H0  the rule as measured (check_prompt_exp.py)
  H1  + going down: the top edge moved down >= 10% of the standing height in the
      second before the loss
  H3  + feet did not rise: the bottom edge at the loss is not higher than the
      standing box's bottom by more than 10% of its height (walking away into a
      doorway moves the feet up the image; a fall does not)
  H13 both
Falls: held-out occluded clips (occ45, occ60). Negatives: the same held-out
occluded non-falls, plus unoccluded validation CAUCAFall, GMDCSA-24 and SPHAR
(people entering buildings and cars, crowds). 10 Hz boxes; wait 3 s.
"""
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
from training import fall_box_candidate as fb  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS  # noqa: E402

B10_OCC = Path("datasets/prepared/pose-actions/boxes-10hz-occ")
B10_VAL = Path("datasets/prepared/pose-actions/boxes-10hz-val")
WAIT, LOOK, MIN = 3.0, 4.0, 0.35


def iou(a, b):
    return fb._iou(a, b)


def tracks_of(t, boxes):
    """{id: [(i, box)]} from a greedy IoU tracker."""
    active, out, next_id = {}, defaultdict(list), 0
    for i in range(len(t)):
        dets = [b[:4] for b in boxes[i] if b[4] >= MIN]
        pairs = sorted(((iou(last, d), tid, k) for tid, (last, seen) in active.items() for k, d in enumerate(dets)), reverse=True)
        used_t, used_d = set(), set()
        for score, tid, k in pairs:
            if score < 0.3 or tid in used_t or k in used_d:
                continue
            used_t.add(tid); used_d.add(k)
            active[tid] = (dets[k], t[i]); out[tid].append((i, dets[k]))
        for k, d in enumerate(dets):
            if k not in used_d:
                active[next_id] = (d, t[i]); out[next_id].append((i, d)); next_id += 1
        active = {tid: v for tid, v in active.items() if t[i] - v[1] <= 6.0}
    return out


def prompts(t, boxes, width, variant):
    first = None
    for _, seq in tracks_of(t, boxes).items():
        vis = {i: b for i, b in seq}
        for i, b in seq:
            if i + 1 >= len(t) or (i + 1) in vis:
                continue
            look = [(k, vis[k]) for k in vis if k <= i and t[i] - t[k] <= LOOK]
            ref_k, ref = max(look, key=lambda kb: kb[1][3] - kb[1][1])
            href = max(ref[3] - ref[1], 1.0)
            if (b[3] - b[1]) < 0.75 * href or b[0] < 0.03 * width or b[2] > 0.97 * width:
                continue
            if t[-1] - t[i] < WAIT:
                continue
            if variant in ("H1", "H13") and not any(0 < t[i] - t[k] <= 1.0 and (b[1] - vb[1]) / href >= 0.10 for k, vb in look):
                continue
            if variant in ("H3", "H13") and b[3] < ref[3] - 0.10 * href:
                continue
            cx, w = (b[0] + b[2]) / 2, b[2] - b[0]
            seen = any(d[4] >= MIN and abs((d[0] + d[2]) / 2 - cx) <= 1.5 * w
                       for k in range(i + 1, len(t)) if t[k] - t[i] <= WAIT for d in boxes[k])
            if not seen:
                ev = t[i] + WAIT
                first = ev if first is None else min(first, ev)
                break
    return first


def cls_of(r):
    if r["source"].startswith("sphar"):
        return f"{r['source']}:{r.get('source_label')}"
    if r["source"] == "caucafall":
        return f"caucafall:{r.get('source_label')}"
    labels = {s["label"] for s in r.get("segments") or []}
    return "gmdcsa24:" + ("lie down/up" if "sleeping" in labels else "exercise" if "exercising" in labels else "fall" if r["visionai_label"] == "falling" else "other")


def main():
    items = []
    for line in Path("behavior-dataset/manifests-sealed/occluded.jsonl").read_text().splitlines():
        r = json.loads(line)
        if r["split"] == "val":
            items.append((r, B10_OCC / f"{r['sample_id']}.npz", r["occlusion"]["level"]))
    for line in Path("work/occ/val-unoccluded.jsonl").read_text().splitlines():
        r = json.loads(line)
        items.append((r, B10_VAL / f"{r['sample_id']}.npz", "unoccluded"))
    out = {}
    for variant in ("H0", "H1", "H3", "H13"):
        by = defaultdict(lambda: defaultdict(int))
        for r, path, level in items:
            if not path.exists():
                continue
            e = np.load(path)
            t, boxes = e["t"].astype(np.float64), e["boxes"]
            width = float(np.nanmax(np.where(boxes[..., 4] >= 0, boxes[..., 2], np.nan))) if (boxes[..., 4] >= 0).any() else 1e9
            width = max(width, 320.0)
            meta = Path(f"datasets/prepared/pose-actions/poses-3hz{'-occ' if level != 'unoccluded' else ''}/{r['sample_id']}.npz")
            if meta.exists():
                width = float(np.load(meta)["width"])
            ev = prompts(t, boxes, width, variant)
            fall = FOLDER_TO_CLASS.get(r["visionai_label"]) == "falling"
            onset = fb.onset_of(r)
            if fall:
                key = f"{level} falls"
                by[key]["n"] += 1
                by[key]["prompted"] += ev is not None
                by[key]["within 3 s"] += bool(ev is not None and onset is not None and onset - 0.5 <= ev <= onset + 3)
            else:
                for key in (f"{level} non-falls", f"{level} {cls_of(r)}"):
                    by[key]["n"] += 1
                    by[key]["prompted"] += ev is not None
        out[variant] = {k: dict(v) for k, v in sorted(by.items())}
        print(f"== {variant}")
        for k, v in sorted(by.items()):
            if "falls" in k or v["prompted"]:
                print(f"   {k:45s} {dict(v)}")
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
