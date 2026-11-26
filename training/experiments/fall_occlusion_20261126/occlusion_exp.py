"""Falls that drop behind furniture: confirm from the box sequence, not the skeleton.

Data: make_occluded.py (synthetic occlusion of CAUCAFall and GMDCSA-24; train =
development, val = held out). Methods, all at the browser's 3 Hz pose times:
  v2            locked candidate (reports/fall-box-20261126), boxes >= 0.35
  DTL           "drop then loss", box track only: the box top drops fast by a
                share of the standing height, and within a short time the person
                is lost or only partly visible (short box, or box sitting on the
                occluder edge) and does not stand back up.
  DTL+reloc     same, but when the track has no box >= 0.35, a box >= 0.15 is
                accepted near where the person was (re-localisation).
  v2 OR DTL(+reloc)
Parameters of DTL are chosen on development clips only (max falls within 3 s at
zero development false alarms), then frozen for the held-out clips. The held-out
clips are also scored without occlusion (original video, boxes >= 0.35), to show
any new false alarms in normal scenes.
Run from the repo root: python training/experiments/fall_occlusion_20261126/occlusion_exp.py OUT.json
"""
from __future__ import annotations

import hashlib
import itertools
import json
import pickle
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
from training import fall_box_candidate as fb  # noqa: E402
from training.pose_action_features import FEATURES, browser_cadence, window_features, window_spans  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS, _rng  # noqa: E402

POSES_OCC = Path("datasets/prepared/pose-actions/poses-3hz-occ")
BOXES_OCC = Path("datasets/prepared/pose-actions/boxes-3hz-occ")
MAN = Path("behavior-dataset/manifests-sealed")
HIGH, LOW = 0.35, 0.15
LOOK_S = 4.0


def class_of(r):
    if r["source"] == "caucafall":
        return "fall" if r["visionai_label"] == "falling" else r.get("source_label", "?")
    labels = {s["label"] for s in r.get("segments") or []}
    if r["visionai_label"] == "falling":
        return "fall"
    if "sleeping" in labels:
        return "lie down/up (bed or mat)"
    if "exercising" in labels:
        return "floor exercise"
    if "sitting" in labels:
        return "sit (chair)"
    return "other ADL"


def load(sample_id, poses, boxes):
    p, q = poses / f"{sample_id}.npz", boxes / f"{sample_id}.npz"
    if not (p.exists() and q.exists()):
        return None
    d, e = np.load(p), np.load(q)
    keep = browser_cadence(d["t"].astype(np.float64), _rng(sample_id.split(".occ")[0], 0))
    return d["kp"][keep], d["present"][keep], d["t"].astype(np.float64)[keep], e["boxes"][keep]


def v2_events(model, lock, kp, present, t, boxes):
    b = boxes.copy()
    b[b[..., 4] < HIGH] = -1.0
    slots = [fb.assign_boxes(kp, present, b, s) for s in range(kp.shape[1])]
    first = None
    for lo, hi in window_spans(t):
        base = window_features(kp[lo:hi], present[lo:hi], t[lo:hi])
        for bx in slots:
            bf = fb.box_features(t, bx, lo, hi)
            if base is None and bf[-1] == 0:
                continue
            x = np.concatenate([base if base is not None else np.zeros(FEATURES), [float(base is not None)], bf])
            if model.predict_proba(x[None])[0, 1] > lock["threshold"]:
                first = t[hi - 1] if first is None else min(first, t[hi - 1])
    return first


def track(boxes, t, reloc: bool):
    """Greedy single-person box track: [N, 4] (nan when lost), starting at the largest early box."""
    n = len(t)
    out = np.full((n, 4), np.nan)
    prev = None
    for i in range(n):
        cands = [b for b in boxes[i] if b[4] >= HIGH]
        best = None
        if prev is None:
            if cands:
                best = max(cands, key=lambda b: (b[3] - b[1]) * (b[2] - b[0]))
        else:
            scored = [(fb._iou(prev, b[:4]), b) for b in cands]
            scored = [s for s in scored if s[0] >= 0.2]
            if scored:
                best = max(scored, key=lambda s: s[0])[1]
            elif reloc:
                # Near the last place: centre inside the last box widened 50% sideways
                # and extended half its height below (the person went down there).
                w, h = prev[2] - prev[0], prev[3] - prev[1]
                region = (prev[0] - 0.25 * w, prev[1], prev[2] + 0.25 * w, prev[3] + 0.5 * h)
                near = [b for b in boxes[i] if LOW <= b[4] < HIGH
                        and region[0] <= (b[0] + b[2]) / 2 <= region[2] and region[1] <= (b[1] + b[3]) / 2 <= region[3]]
                if near:
                    best = max(near, key=lambda b: b[4])
        if best is not None:
            out[i] = best[:4]
            prev = best[:4]
    return out


def dtl_event(t, bx, params):
    """First time the drop-then-loss rule fires, or None."""
    drop_min, drop_s, after_s, short_max, recover = params
    h = bx[:, 3] - bx[:, 1]
    for i in range(len(t)):
        if np.isnan(bx[i, 0]):
            continue
        look = [j for j in range(i) if t[i] - t[j] <= LOOK_S and not np.isnan(bx[j, 0])]
        if not look:
            continue
        ref = max(look, key=lambda j: h[j])
        href = max(h[ref], 1.0)
        # Fast drop of the top edge ending at i.
        fast = [j for j in look if t[i] - t[j] <= drop_s and (bx[i, 1] - bx[j, 1]) / href >= drop_min and h[j] >= 0.8 * href]
        if not fast:
            continue
        # Within after_s: lost, or short (only part visible), and never back up near the standing top.
        later = [k for k in range(i, len(t)) if t[k] - t[i] <= after_s]
        if not later or t[later[-1]] - t[i] < min(after_s, t[-1] - t[i]) - 1e-6:
            continue
        lost = [k for k in later if np.isnan(bx[k, 0])]
        short = [k for k in later if not np.isnan(bx[k, 0]) and h[k] <= short_max * href]
        back = [k for k in later if not np.isnan(bx[k, 0]) and bx[k, 1] <= bx[ref, 1] + recover * href]
        if (lost or short) and not back:
            return t[later[-1]]  # decided at the end of the confirmation span
    return None


GRID = list(itertools.product((0.3, 0.4, 0.5), (0.7, 1.0, 1.5), (1.0, 1.5), (0.45, 0.55, 0.65), (0.2, 0.3)))


def main() -> int:
    lock = json.loads(Path("reports/fall-box-20261126/lock.json").read_text())
    payload = Path("reports/fall-box-20261126/model.pkl").read_bytes()
    assert hashlib.sha256(payload).hexdigest() == lock["model_sha256"]
    model = pickle.loads(payload)
    rows = [json.loads(line) for line in (MAN / "occluded.jsonl").read_text().splitlines()]
    data = []
    for r in rows:
        got = load(r["sample_id"], POSES_OCC, BOXES_OCC)
        if got is None:
            continue
        kp, present, t, boxes = got
        base_id = r["sample_id"].rsplit(".", 1)[0]
        onset = fb.onset_of(r)
        after = (t >= (onset or 0)) if onset is not None else np.ones(len(t), bool)
        skeleton_after = float(present[after].any(axis=1).mean()) if after.any() else 1.0
        data.append({"id": r["sample_id"], "base": base_id, "split": r["split"], "level": r["occlusion"]["level"],
                     "fall": FOLDER_TO_CLASS[r["visionai_label"]] == "falling", "cls": class_of(r), "onset": onset,
                     "t": t, "kp": kp, "present": present, "boxes": boxes, "skeleton_after": skeleton_after,
                     "trk": track(boxes, t, False), "trk_reloc": track(boxes, t, True)})
    # Unoccluded held-out clips, standard boxes (>= 0.35), for false alarms in normal scenes.
    plain = []
    for name in ("caucafall", "gmdcsa24"):
        for line in (MAN / f"{name}.jsonl").read_text().splitlines():
            r = json.loads(line)
            if r["split"] != "val":
                continue
            got = load(r["sample_id"], fb.POSES, fb.BOXES)
            if got is None:
                continue
            kp, present, t, boxes = got
            plain.append({"id": r["sample_id"], "fall": FOLDER_TO_CLASS[r["visionai_label"]] == "falling", "cls": class_of(r),
                          "onset": fb.onset_of(r), "t": t, "kp": kp, "present": present, "boxes": boxes,
                          "trk": track(boxes, t, False)})

    def outcome(c, ev):
        if ev is None:
            return "none"
        if not c["fall"]:
            return "alarm"
        if c["onset"] is None:
            return "caught"
        return "early" if ev < c["onset"] - 0.5 else "timely" if ev <= c["onset"] + 3.0 else "late"

    # Choose DTL parameters on development (train) clips only.
    dev = [c for c in data if c["split"] == "train"]
    chosen = {}
    for key in ("trk", "trk_reloc"):
        best = None
        for params in GRID:
            outs = [outcome(c, dtl_event(c["t"], c[key], params)) for c in dev]
            alarms = sum(o == "alarm" for o in outs)
            timely = sum(o == "timely" for o in outs)
            early = sum(o == "early" for o in outs)
            score = (-(alarms + early), timely)
            if best is None or score > best[0]:
                best = (score, params, {"dev_timely": timely, "dev_alarms": alarms, "dev_early": early,
                                        "dev_falls": sum(c["fall"] for c in dev), "dev_negatives": sum(not c["fall"] for c in dev)})
        chosen[key] = {"params": dict(zip(("drop_min", "drop_s", "after_s", "short_max", "recover"), best[1], strict=True)), **best[2]}
    v2_cache = {}

    def v2(c):
        if c["id"] not in v2_cache:
            v2_cache[c["id"]] = v2_events(model, lock, c["kp"], c["present"], c["t"], c["boxes"])
        return v2_cache[c["id"]]

    methods = {
        "v2": lambda c: v2(c),
        "DTL": lambda c: dtl_event(c["t"], c["trk"], tuple(chosen["trk"]["params"].values())),
        "DTL+reloc": lambda c: dtl_event(c["t"], c.get("trk_reloc", c["trk"]), tuple(chosen["trk_reloc"]["params"].values())),
    }
    methods["v2 OR DTL+reloc"] = lambda c: min([e for e in (methods["v2"](c), methods["DTL+reloc"](c)) if e is not None], default=None)

    def table(clips):
        res = {}
        for name, fn in methods.items():
            by = defaultdict(lambda: defaultdict(int))
            for c in clips:
                o = outcome(c, fn(c))
                hidden = "hidden" if c.get("skeleton_after", 1.0) < 0.5 else "visible"
                for key in (f"{'fall' if c['fall'] else 'not fall'}:{c['cls']}", f"{'falls' if c['fall'] else 'non-falls'} (all)",
                            f"{'falls' if c['fall'] else 'non-falls'} ({hidden} after onset)" if c["fall"] else None):
                    if key:
                        by[key]["n"] += 1
                        by[key][o] += 1
            res[name] = {k: dict(v) for k, v in sorted(by.items())}
        return res

    held = [c for c in data if c["split"] == "val"]
    out = {"chosen_on_development": chosen,
           "held_out_occ45": table([c for c in held if c["level"] == "occ45"]),
           "held_out_occ60": table([c for c in held if c["level"] == "occ60"]),
           "held_out_unoccluded": table(plain),
           "development_all_levels": table(dev)}
    text = json.dumps(out, indent=1)
    Path(sys.argv[1]).write_text(text) if len(sys.argv) > 1 else print(text)
    for split in ("held_out_occ45", "held_out_occ60", "held_out_unoccluded"):
        for name, res in out[split].items():
            f, n = res.get("falls (all)", {}), res.get("non-falls (all)", {})
            print(f"{split:20s} {name:16s} falls timely {f.get('timely', 0)}/{f.get('n', 0)} (late {f.get('late', 0)}, early {f.get('early', 0)})  alarms {n.get('alarm', 0)}/{n.get('n', 0)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
