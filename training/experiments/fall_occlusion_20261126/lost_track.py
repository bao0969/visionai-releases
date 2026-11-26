"""Reference (Python) for lib/ai/out-of-sight-check.ts and the cross-check of the
lost-track branch on public clips, by group.

OutOfSight mirrors the TypeScript class step by step (parity fixture):
  - a camera gap longer than max_gap_s clears all pending checks and the history
    (the loss was not observed), so a frozen or reconnecting camera never prompts;
  - a candidate needs standing evidence in the lookback: box aspect >= stand_aspect
    ("aspect"), or the box centre moved sideways >= stand_walk x width in 3 s
    ("walk"), or either ("either");
  - the person seen again (their track, or any detection near the place) at any
    sample up to and including the decision sample cancels the prompt.
Prompts are "check this person" displays, never alarms.

Groups (held-out / validation clips only, 10 Hz boxes, multi-person tracker):
  hidden falls (occ45/occ60 val falls), walking out at the frame edge (all
  unoccluded val clips), walking behind another person (a synthetic second walker
  crosses in front of the person and hides them), camera gap (2/5/12 s of no
  samples injected), back before the deadline (a standing box put back at the
  loss place 1.0/2.0/2.9 s after the loss, or at the first sample after it),
  sitting low and lying down on purpose (CAUCAFall sit down, GMDCSA sitting and
  lie-down, occluded and not). For each: prompts, falls within 3 s, latency.
The same groups also test keeping the right person when another appears:
plain IoU tracking vs IoU with constant-velocity prediction.

    python training/experiments/fall_occlusion_20261126/lost_track.py OUT.json
"""
from __future__ import annotations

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
DEFAULTS = {"wait_s": 3.0, "lookback_s": 4.0, "tall_share": 0.75, "edge_share": 0.03, "near_widths": 1.5,
            "min_score": 0.35, "min_drop_share": 0.1, "stand_aspect": 2.4, "stand_walk": 0.5, "standing": "either",
            "max_gap_s": 1.0}


class OutOfSight:
    def __init__(self, frame_width, **options):
        self.w = frame_width
        self.o = {**DEFAULTS, **options}
        self.history, self.pending, self.fired, self.last_t = [], [], False, None

    def _standing(self, look):
        o = self.o
        aspect = any((b[3] - b[1]) / max(b[2] - b[0], 1.0) >= o["stand_aspect"] for _, b in look)
        end = look[-1][0]
        recent = [(t, b) for t, b in look if end - t <= 3.0]
        cx = [(b[0] + b[2]) / 2 for _, b in recent]
        width = max(b[2] - b[0] for _, b in recent)
        walk = (max(cx) - min(cx)) >= o["stand_walk"] * width
        return {"aspect": aspect, "walk": walk, "either": aspect or walk, "none": True}[o["standing"]]

    def push(self, t, track, dets):
        o = self.o
        if self.last_t is not None and t - self.last_t > o["max_gap_s"]:
            self.history, self.pending = [], []
        prev = self.history[-1] if self.history else None
        if prev is not None and prev[1] is not None and track is None:
            jt, jb = prev
            look = [(et, eb) for et, eb in self.history if eb is not None and jt - et <= o["lookback_s"]]
            tallest = max(eb[3] - eb[1] for _, eb in look)
            down = o["min_drop_share"] <= 0 or any(0 < jt - et <= 1.0 and (jb[1] - eb[1]) / tallest >= o["min_drop_share"] for et, eb in look)
            if (self._standing(look) and down and (jb[3] - jb[1]) >= o["tall_share"] * tallest
                    and jb[0] >= o["edge_share"] * self.w and jb[2] <= (1 - o["edge_share"]) * self.w):
                self.pending.append({"lost": jt, "cx": (jb[0] + jb[2]) / 2, "width": jb[2] - jb[0], "seen": False})
        self.history.append((t, track))
        while len(self.history) > 1 and t - self.history[0][0] > o["lookback_s"] + o["wait_s"] + 1:
            self.history.pop(0)
        self.last_t = t
        due = None
        for p in self.pending:
            if track is not None or any(d[4] >= o["min_score"] and abs((d[0] + d[2]) / 2 - p["cx"]) <= o["near_widths"] * p["width"] for d in dets):
                p["seen"] = True
        for p in self.pending:
            if t - p["lost"] >= o["wait_s"] and not p["seen"] and not self.fired and due is None:
                due = p["lost"] + o["wait_s"]
        self.pending = [p for p in self.pending if t - p["lost"] < o["wait_s"]]
        if due is not None:
            self.fired = True
        return due


def iou(a, b):
    return fb._iou(a, b)


def track_all(t, frames, predict):
    """Multi-person tracker: {id: {i: box}}. With predict, a track is matched at its
    constant-velocity predicted box and is kept 2 s without a match (coasting)."""
    active, out, next_id = {}, defaultdict(dict), 0
    for i in range(len(t)):
        dets = [list(b[:4]) for b in frames[i] if b[4] >= 0.35]
        cands = []
        for tid, a in active.items():
            box = a["box"]
            if predict and a["vel"] is not None:
                dt = t[i] - a["t"]
                box = [box[0] + a["vel"][0] * dt, box[1] + a["vel"][1] * dt, box[2] + a["vel"][0] * dt, box[3] + a["vel"][1] * dt]
            for k, d in enumerate(dets):
                cands.append((iou(box, d), tid, k))
        used_t, used_d = set(), set()
        for score, tid, k in sorted(cands, reverse=True):
            if score < 0.3 or tid in used_t or k in used_d:
                continue
            used_t.add(tid)
            used_d.add(k)
            a = active[tid]
            dt = max(t[i] - a["t"], 1e-3)
            cx0, cy0 = (a["box"][0] + a["box"][2]) / 2, (a["box"][1] + a["box"][3]) / 2
            cx1, cy1 = (dets[k][0] + dets[k][2]) / 2, (dets[k][1] + dets[k][3]) / 2
            vel = ((cx1 - cx0) / dt, (cy1 - cy0) / dt)
            a.update(box=dets[k], t=t[i], vel=vel if a["vel"] is None else (0.5 * vel[0] + 0.5 * a["vel"][0], 0.5 * vel[1] + 0.5 * a["vel"][1]))
            out[tid][i] = dets[k]
        for k, d in enumerate(dets):
            if k not in used_d:
                active[next_id] = {"box": d, "t": t[i], "vel": None}
                out[next_id][i] = d
                next_id += 1
        keep = 2.0 if predict else 0.5
        active = {tid: a for tid, a in active.items() if t[i] - a["t"] <= keep}
    return out


def run_prompts(t, frames, width, options, predict=False):
    """First prompt over all tracks (time), or None."""
    tracks = track_all(t, frames, predict)
    first = None
    for _, seq in tracks.items():
        if not seq:
            continue
        mon = OutOfSight(width, **options)
        start = min(seq)
        for i in range(start, len(t)):
            due = mon.push(t[i], seq.get(i), [b for b in frames[i] if b[4] >= 0.35])
            if due is not None:
                first = due if first is None else min(first, due)
                break
    return first


# ---------------------------------------------------------------- synthetic edits
def with_gap(t, frames, start, length):
    keep = (t < start) | (t >= start + length)
    return t[keep], frames[keep]


def walker_crossing(t, frames, at):
    """A second person walks in front of the main (largest) person from left to right
    over 2 s starting at `at`; while they overlap by IoU > 0.3 the main person's
    detection is hidden. Returns new frames and the main person's box per sample."""
    frames = frames.copy()
    main = []
    for i in range(len(t)):
        live = [b for b in frames[i] if b[4] >= 0.35]
        main.append(max(live, key=lambda b: (b[3] - b[1]) * (b[2] - b[0])) if live else None)
    ref = next((m for m in main if m is not None), None)
    if ref is None:
        return frames, main
    w, h = ref[2] - ref[0], ref[3] - ref[1]
    cx = (ref[0] + ref[2]) / 2
    for i in range(len(t)):
        if not at <= t[i] <= at + 2.0:
            continue
        x = cx - 2 * w + 4 * w * (t[i] - at) / 2.0
        walker = np.array([x - w / 2, ref[1], x + w / 2, ref[1] + h, 0.9], dtype=np.float32)
        rows = [b for b in frames[i] if b[4] >= 0]
        if main[i] is not None and iou(main[i][:4], walker[:4]) > 0.3:
            rows = [b for b in rows if not np.allclose(b, main[i])]
        rows.append(walker)
        new = np.full_like(frames[i], -1.0)
        new[:min(len(rows), len(new))] = np.array(rows[:len(new)])
        frames[i] = new
    return frames, main


def back_early(t, frames, lost_t, after, place):
    frames = frames.copy()
    for i in range(len(t)):
        if t[i] >= lost_t + after:
            new = np.full_like(frames[i], -1.0)
            new[0] = np.array([*place, 0.9], dtype=np.float32)
            frames[i] = new
            break
    return frames


def load(path):
    e = np.load(path)
    return e["t"].astype(np.float64), e["boxes"]


def width_of(sample_id, occluded):
    p = Path(f"datasets/prepared/pose-actions/poses-3hz{'-occ' if occluded else ''}/{sample_id}.npz")
    return float(np.load(p)["width"]) if p.exists() else 1e9


def main():
    occ = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/occluded.jsonl").read_text().splitlines()]
    occ = [r for r in occ if r["split"] == "val"]
    val = [json.loads(line) for line in Path("work/occ/val-unoccluded.jsonl").read_text().splitlines()]
    fall = lambda r: FOLDER_TO_CLASS.get(r["visionai_label"]) == "falling"  # noqa: E731

    def sit_or_lie(r):
        if r["source"] == "caucafall":
            return "sitting low" if r.get("source_label") == "Sit down" else None
        if r["source"] != "gmdcsa24" or fall(r):
            return None
        labels = {s["label"] for s in r.get("segments") or []}
        return "lying down on purpose" if "sleeping" in labels else "sitting low" if "sitting" in labels else None

    results = {}
    for standing in ("none", "aspect", "walk", "either"):
        for predict in (False, True):
            options = {"standing": standing}
            g = defaultdict(lambda: {"n": 0, "prompts": 0, "timely": 0, "latency": []})

            def add(group, ev, r=None):
                x = g[group]
                x["n"] += 1
                if ev is None:
                    return
                x["prompts"] += 1
                if r is not None and fall(r) and fb.onset_of(r) is not None:
                    lat = ev - fb.onset_of(r)
                    x["latency"].append(round(lat, 2))
                    x["timely"] += int(-0.5 <= lat <= 3.0)

            for r in occ:
                t, frames = load(B10_OCC / f"{r['sample_id']}.npz")
                width = width_of(r["sample_id"], True)
                level = r["occlusion"]["level"]
                ev = run_prompts(t, frames, width, options, predict)
                if fall(r):
                    add(f"hidden falls {level}", ev, r)
                    # Camera gaps after the onset: the loss is not observed.
                    onset = fb.onset_of(r) or 0.0
                    for length in (2.0, 5.0, 12.0):
                        tg, fg = with_gap(t, frames, onset, length)
                        add(f"camera gap {length:g} s from the fall onset (hidden falls)", run_prompts(tg, fg, width, options, predict), None)
                    # Back before the deadline: a standing box at the loss place.
                    if ev is not None:
                        lost = ev - options.get("wait_s", DEFAULTS["wait_s"])
                        ref = max((b for fr in frames for b in fr if b[4] >= 0.35), key=lambda b: b[3] - b[1])
                        for after in (1.0, 2.0, 2.9, 3.05):
                            fb2 = back_early(t, frames, lost, after, ref[:4])
                            add(f"back before the deadline ({after:g} s after the loss)", run_prompts(t, fb2, width, options, predict), None)
                else:
                    group = sit_or_lie(r)
                    add(f"{group} ({level})" if group else f"other non-falls ({level})", ev)
            for r in val:
                path = B10_VAL / f"{r['sample_id']}.npz"
                if not path.exists():
                    continue
                t, frames = load(path)
                width = width_of(r["sample_id"], False)
                ev = run_prompts(t, frames, width, options, predict)
                group = sit_or_lie(r)
                if fall(r):
                    add("visible falls (unoccluded)", ev, r)
                elif group:
                    add(f"{group} (unoccluded)", ev)
                else:
                    add("everyday clips incl. walking out at the edge (unoccluded)", ev)
                for length in (2.0, 5.0, 12.0):
                    tg, fg = with_gap(t, frames, t[0] + 1.0, length)
                    add(f"camera gap {length:g} s (unoccluded clips)", run_prompts(tg, fg, width, options, predict))
                if r["source"] in ("caucafall", "gmdcsa24") and not fall(r):
                    fw, main_box = walker_crossing(t, frames, t[0] + 1.0)
                    add("walking behind another person (synthetic crossing)", run_prompts(t, fw, width, options, predict))
                    if standing == "none":
                        # Same person before and after the crossing? (identity, independent of the prompt)
                        tracks = track_all(t, fw, predict)
                        def owner(i):
                            m = main_box[i]
                            return next((tid for tid, seq in tracks.items() if i in seq and m is not None and iou(seq[i], m[:4]) > 0.9), None)
                        before = [i for i in range(len(t)) if t[i] < t[0] + 1.0 and main_box[i] is not None]
                        after = [i for i in range(len(t)) if t[i] > t[0] + 3.2 and main_box[i] is not None]
                        if before and after and owner(before[-1]) is not None:
                            gid = g["same person kept after another walked in front"]
                            gid["n"] += 1
                            gid["prompts"] += int(owner(before[-1]) == owner(after[0]))
            key = f"standing={standing} predict={predict}"
            results[key] = {k: {**v, "latency_median_s": float(np.median(v["latency"])) if v["latency"] else None, "latency": None}
                            for k, v in sorted(g.items())}
            print("==", key, flush=True)
            for k, v in sorted(g.items()):
                lat = f" median latency {np.median(v['latency']):.2f} s" if v["latency"] else ""
                print(f"   {k:62s} prompts {v['prompts']}/{v['n']}" + (f" within 3 s {v['timely']}" if "falls" in k and "gap" not in k else "") + lat, flush=True)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
