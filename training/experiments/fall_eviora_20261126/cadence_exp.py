"""Box-only "needs a check" cues on real EVIORA-HAR video at 1-10 Hz.

EVIORA (Zenodo 22239523, CC BY-NC, evaluation only): 45 falls (healthy adults,
lab) and 45 older-adult ADL trials (homes / nursing homes: walk, stand-sit,
sit-lay = lying down on purpose), each from the full-view (FV) and the partly
occluded (OV) static camera. Person boxes from the shipped COCO detector at
20 Hz, thinned to 10 / 6.7 / 5 / 3.3 / 1 Hz. Multi-person tracker with
constant-velocity prediction (lost_track.track_all, predict=True).

Cues (parameters fixed before this set was looked at; nothing is tuned here):
  OOS        lost_track.OutOfSight defaults (standing evidence, going down),
             waits 1.5 / 2 / 3 s; also with standing="none"
  DTL        drop then loss (occlusion_exp.dtl_event) with the parameters chosen
             on synthetic development clips at 10 Hz (rules10_exp: 0.5, 0.5,
             1.5, 0.45, 0.2), on each track
  OOS|DTL    either
Timing is measured from the landing time L (end of the trimmed falling segment):
"within 3 s" = first prompt in [L - 1.5 s, L + 2 s], i.e. within 3 s of a fall start
about 1 s before landing. Reports per group: prompted, within 3 s, median latency
after landing; for
ADL: prompted per activity and for clips with two or more people.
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
spec = importlib.util.spec_from_file_location("o", "training/experiments/fall_occlusion_20261126/occlusion_exp.py")
o = importlib.util.module_from_spec(spec)
spec.loader.exec_module(o)

BOXES = Path("datasets/prepared/pose-actions/boxes-20hz-eviora")
RATES = {"10 Hz": 2, "6.7 Hz": 3, "5 Hz": 4, "3.3 Hz": 6, "1 Hz": 20}
DTL_PARAMS = (0.5, 0.5, 1.5, 0.45, 0.2)


def cues(t, frames, width):
    tracks = lt.track_all(t, frames, True)
    res = {}
    for wait in (1.5, 2.0, 3.0):
        for standing in ("either", "none"):
            first = None
            for _, seq in tracks.items():
                mon = lt.OutOfSight(width, wait_s=wait, standing=standing)
                for i in range(min(seq), len(t)):
                    due = mon.push(t[i], seq.get(i), [b for b in frames[i] if b[4] >= 0.35])
                    if due is not None:
                        first = due if first is None else min(first, due)
                        break
            res[f"OOS wait {wait:g}s{' (no standing check)' if standing == 'none' else ''}"] = first
    first = None
    for _, seq in tracks.items():
        bx = np.full((len(t), 4), np.nan)
        for i, b in seq.items():
            bx[i] = b
        ev = o.dtl_event(t, bx, DTL_PARAMS)
        if ev is not None:
            first = ev if first is None else min(first, ev)
    res["DTL"] = first
    for wait in (1.5, 2.0, 3.0):
        a, b = res[f"OOS wait {wait:g}s"], res["DTL"]
        res[f"OOS wait {wait:g}s | DTL"] = min([x for x in (a, b) if x is not None], default=None)
    return res


def main():
    rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/eviora.jsonl").read_text().splitlines()]
    out = {}
    for rate, step in RATES.items():
        g = defaultdict(lambda: defaultdict(lambda: {"n": 0, "prompted": 0, "timely": 0, "lat": []}))
        for r in rows:
            p = BOXES / f"{r['sample_id']}.npz"
            if not p.exists():
                continue
            e = np.load(p)
            t, frames = e["t"].astype(np.float64)[::step], e["boxes"][::step]
            width = 1280.0
            many = float(((frames[..., 4] >= 0.35).sum(axis=1) >= 2).mean()) >= 0.1
            fall = r["visionai_label"] == "falling"
            view = r["camera_view"]
            groups = [f"falls {view}"] if fall else [f"ADL {view}: {r['source_label']}", f"ADL {view} (all)"] + ([f"ADL {view}: two or more people"] if many else [])
            for cue, ev in cues(t, frames, width).items():
                for grp in groups:
                    x = g[cue][grp]
                    x["n"] += 1
                    if ev is None:
                        continue
                    x["prompted"] += 1
                    if fall and r.get("landing_s") is not None:
                        lat = ev - r["landing_s"]
                        x["lat"].append(round(lat, 2))
                        x["timely"] += int(-1.5 <= lat <= 2.0)
        out[rate] = {cue: {grp: {"n": v["n"], "prompted": v["prompted"], "within_3s": v["timely"],
                                 "median_latency_s": float(np.median(v["lat"])) if v["lat"] else None}
                           for grp, v in sorted(groups.items())} for cue, groups in g.items()}
        print(f"== {rate}", flush=True)
        for cue in ("OOS wait 3s", "OOS wait 2s", "OOS wait 1.5s", "OOS wait 1.5s (no standing check)", "DTL", "OOS wait 1.5s | DTL"):
            d = out[rate].get(cue, {})
            line = " | ".join(f"{grp}: {v['prompted']}/{v['n']}" + (f" ({v['within_3s']} in 3 s, med {v['median_latency_s']})" if grp.startswith("falls") else "")
                              for grp, v in d.items() if grp.startswith("falls") or "(all)" in grp or "two or more" in grp or "Sit-Lay" in grp or "Sit-lay" in grp)
            print(f"  {cue:36s} {line}", flush=True)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
