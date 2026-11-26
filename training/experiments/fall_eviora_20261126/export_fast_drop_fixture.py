"""Parity fixture for lib/ai/fast-drop-check.ts (main) from the Python reference.

Clips: EVIORA-HAR (10 Hz and 5 Hz), falls and ADL from both cameras, and
unoccluded validation clips (falls, kneel, pick up, sitting, SPHAR outdoor with
prompts). Tracks come from lost_track.track_all (predict=True); the TypeScript
check receives the same track ids and boxes, plus every detection >= 0.35.
Expected: per track, the earliest confirmation + 2 s among confirmations that stay
low (fastbox_persist_exp.confirmations / stays_low), or null.

    python training/experiments/fall_eviora_20261126/export_fast_drop_fixture.py OUT.json
"""
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
spec = importlib.util.spec_from_file_location("pe", "training/experiments/fall_eviora_20261126/fastbox_persist_exp.py")
pe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pe)
fx, lt = pe.fx, pe.lt
T = 2.0


def clip(sample_id, path, step):
    e = np.load(path)
    t, frames = e["t"].astype(np.float64)[::step], e["boxes"][::step]
    tracks = lt.track_all(t, frames, True)
    expected = {}
    for tid, seq in tracks.items():
        evs = []
        if len(seq) >= fx.STAND_N + 2:
            evs = [tc + T for tc, st in pe.confirmations(t, seq, frames) if pe.stays_low(t, seq, tc, st, T)]
        expected[str(tid)] = round(min(evs), 6) if evs else None
    people = [[[int(tid), [float(v) for v in seq[i]]] for tid, seq in tracks.items() if i in seq] for i in range(len(t))]
    dets = [[[float(v) for v in b[:5]] for b in frames[i] if b[4] >= 0.35] for i in range(len(t))]
    return {"id": f"{sample_id}@{10 // step if step < 3 else 5}Hz" if not sample_id.startswith("eviora") else f"{sample_id}@{20 // step}Hz",
            "t": [float(x) for x in t], "people": people, "detections": dets, "expected": expected}


def main():
    ev = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/eviora.jsonl").read_text().splitlines()]
    root = Path("datasets/prepared/pose-actions/boxes-20hz-eviora")
    picked = [r for r in ev if r["visionai_label"] == "falling" and r["camera_view"] == "OV"][:5]
    picked += [r for r in ev if r["visionai_label"] == "falling" and r["camera_view"] == "FV"][:3]
    picked += [r for r in ev if r["visionai_label"] != "falling" and r["source_label"].startswith("Stand")][:3]
    picked += [r for r in ev if r["visionai_label"] != "falling" and r["source_label"].startswith("Sit")][:1]
    clips = [clip(r["sample_id"], root / f"{r['sample_id']}.npz", 2) for r in picked]
    clips += [clip(r["sample_id"], root / f"{r['sample_id']}.npz", 4) for r in picked[:3]]
    val = [json.loads(line) for line in Path("work/occ/val-unoccluded.jsonl").read_text().splitlines()]
    vroot = Path("datasets/prepared/pose-actions/boxes-10hz-val")
    want = {"falls": 4, "CAUCAFall Kneel": 3, "CAUCAFall Pick up object": 3, "sitting low": 2, "other ADL": 2}
    for r in val:
        g = pe.group_of(r)
        p = vroot / f"{r['sample_id']}.npz"
        if want.get(g, 0) > 0 and p.exists():
            want[g] -= 1
            clips.append(clip(r["sample_id"], p, 1))
    sphar = [r for r in val if pe.group_of(r).startswith("SPHAR")]
    hits = 0
    for r in sphar:
        p = vroot / f"{r['sample_id']}.npz"
        if hits >= 2 or not p.exists():
            continue
        c = clip(r["sample_id"], p, 1)
        if any(v is not None for v in c["expected"].values()):
            clips.append(c)
            hits += 1
    out = {"source": "training/experiments/fall_eviora_20261126/fastbox_persist_exp.py (research branch)", "stay_low_s": T, "clips": clips}
    Path(sys.argv[1]).write_text(json.dumps(out, separators=(",", ":")))
    n = sum(v is not None for c in clips for v in c["expected"].values())
    print(len(clips), "clips,", n, "tracks with a hint")


if __name__ == "__main__":
    main()
