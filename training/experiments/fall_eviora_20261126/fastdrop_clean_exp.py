"""Clean test of the shipped fast box-drop hint (main 8443979, lib/ai/fast-drop-check.ts).

Rule locked before this run: Codex's fast-box thresholds and stays low T = 2 s,
through the Python reference (fastbox_persist_exp, parity-tested against the
TypeScript module). Nothing is tuned here. Sets: UB-SuitFall, URFall, Le2i and
HQFDS (test-only sets; each was opened before for candidate v2, never for this
rule). 10 Hz boxes from the shipped COCO detector, also thinned to 5 Hz.
Reported per set and per activity: prompted clips, and for falls with a labelled
onset, prompts within [onset - 0.5 s, onset + 3 s] and the median latency.
"""
import importlib.util
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
spec = importlib.util.spec_from_file_location("pe", "training/experiments/fall_eviora_20261126/fastbox_persist_exp.py")
pe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pe)
T = 2.0
SETS = ("ubsuitfall", "urfall", "le2i", "hqfds")


def group(r):
    fall = r["visionai_label"] == "falling"
    if r["source"].startswith("le2i") or "+" in str(r.get("source_label")):
        return "falls" if fall else ("ADL with sitting" if "sit" in r["source_label"] else "ADL other")
    return ("falls: " if fall else "ADL: ") + str(r.get("source_label"))


def main():
    out = {}
    for s in SETS:
        rows = [json.loads(line) for line in Path(f"behavior-dataset/manifests-sealed/{s}.jsonl").read_text().splitlines()]
        for step, rate in ((1, "10 Hz"), (2, "5 Hz")):
            g = defaultdict(lambda: {"n": 0, "prompted": 0, "timed": 0, "timely": 0, "lat": []})
            for r in rows:
                p = Path(f"datasets/prepared/pose-actions/boxes-10hz-{s}") / f"{r['sample_id']}.npz"
                if not p.exists():
                    continue
                e = np.load(p)
                t, frames = e["t"].astype(np.float64)[::step], e["boxes"][::step]
                ev = pe.clip_events(t, frames, (T,))[T]
                x = g[group(r)]
                x["n"] += 1
                onset = r.get("first_fall_s")
                if r["visionai_label"] == "falling" and onset is not None:
                    x["timed"] += 1
                if ev is None:
                    continue
                x["prompted"] += 1
                if r["visionai_label"] == "falling" and onset is not None:
                    x["lat"].append(round(ev - onset, 2))
                    x["timely"] += int(-0.5 <= ev - onset <= 3.0)
            out[f"{s} {rate}"] = {k: {"n": v["n"], "prompted": v["prompted"], "with_onset": v["timed"], "within_3s": v["timely"],
                                      "median_latency_s": float(np.median(v["lat"])) if v["lat"] else None} for k, v in sorted(g.items())}
            print(f"== {s} {rate}", flush=True)
            for k, v in out[f"{s} {rate}"].items():
                extra = f" within 3 s {v['within_3s']}/{v['with_onset']}, median {v['median_latency_s']}" if k.startswith("falls") and v["with_onset"] else ""
                print(f"   {k:40s} {v['prompted']}/{v['n']}{extra}", flush=True)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
