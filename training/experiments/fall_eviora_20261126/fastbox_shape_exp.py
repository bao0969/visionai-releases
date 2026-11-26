"""Third signal for Codex's fast-box rule: the resting box is wide.

Codex's rule (fastbox_exp, thresholds unchanged) plus "stays low" with the locked
T = 2 s (fastbox_persist_exp). New: the median width/height of the person's own
box over [tc, tc + 2 s] must be >= A. A lying person is wide; a kneeling,
crouching or seated one stays about as tall as wide (looked at on development
clips only: unoccluded kneel 1.07, pick-up 0.67-0.89, sitting 0.84-0.85, most
falls >= 1.15).

A is chosen on development data only (synthetic-occlusion train + unoccluded
CAUCAFall/GMDCSA train, 10 Hz) over A in {0, 1.0, 1.1, 1.2, 1.3, 1.5}, by the
largest (falls within 3 s / falls) - (non-fall prompts / non-falls); ties go to
the smaller A. Declared before any held-out set is scored. It is then locked and
every held-out set is reported separately and by group, with A = 0 (stays low
only) next to it.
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
fx, lt = pe.fx, pe.lt

T = 2.0
AS = (0.0, 1.0, 1.1, 1.2, 1.3, 1.5)


def rest_aspect(t, seq, tc):
    ar = [(seq[i][2] - seq[i][0]) / max(seq[i][3] - seq[i][1], 1.0) for i in seq if tc - 1e-9 <= t[i] <= tc + T + 1e-9]
    return float(np.median(ar)) if ar else 0.0


def clip_events(t, frames, As):
    found = {a: None for a in As}
    for _, seq in lt.track_all(t, frames, True).items():
        if len(seq) < fx.STAND_N + 2:
            continue
        for tc, st in pe.confirmations(t, seq, frames):
            if not pe.stays_low(t, seq, tc, st, T):
                continue
            asp = rest_aspect(t, seq, tc)
            for a in As:
                if asp >= a and (found[a] is None or tc + T < found[a]):
                    found[a] = tc + T
    return found


pe.clip_events = clip_events  # evaluate() then scores {A: ...} instead of {T: ...}


def main():
    sets = pe.load_sets()
    out = {"T": T, "dev": {}}
    dev = defaultdict(lambda: [0, 0, 0, 0])
    for name, items in sets.items():
        if name.startswith("dev"):
            for a, res in pe.evaluate(items, AS).items():
                out["dev"][f"{name} A={a:g}"] = res
                for j, v in enumerate(pe.totals(res)):
                    dev[a][j] += v
    score = {a: dev[a][0] / dev[a][1] - dev[a][2] / dev[a][3] for a in AS}
    for a in AS:
        print(f"dev A={a:g}: falls within 3 s {dev[a][0]}/{dev[a][1]}, non-fall prompts {dev[a][2]}/{dev[a][3]}, J {score[a]:.3f}", flush=True)
    A = max(AS, key=lambda a: (round(score[a], 9), -a))
    out["locked_A"] = A
    print(f"locked A = {A:g}", flush=True)
    for name, items in sets.items():
        if name.startswith("held out"):
            for step, rate in ((1, "10 Hz"), (2, "5 Hz")):
                res = pe.evaluate(items, (0.0, A), step)
                out[f"{name} {rate} (stays low only)"], out[f"{name} {rate}"] = res[0.0], res[A]
    ev_rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/eviora.jsonl").read_text().splitlines()]
    items = [(r, Path("datasets/prepared/pose-actions/boxes-20hz-eviora") / f"{r['sample_id']}.npz") for r in ev_rows]
    for step, rate in ((2, "10 Hz"), (3, "6.7 Hz"), (4, "5 Hz")):
        res = pe.evaluate(items, (0.0, A), step, eviora=True)
        out[f"held out: EVIORA {rate} (stays low only)"], out[f"held out: EVIORA {rate}"] = res[0.0], res[A]
    for name in [k for k in out if k.startswith("held out")]:
        print("==", name)
        for k, v in out[name].items():
            print(f"   {k:50s} {v['prompted']}/{v['n']}" + (f" within 3 s {v['within_3s']}, median {v['median_latency_s']}" if k.endswith("falls") else ""), flush=True)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
