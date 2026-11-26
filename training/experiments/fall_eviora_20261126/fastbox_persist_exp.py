"""Second signal for Codex's fast-box rule: the person stays low.

After the rule confirms at tc (fastbox_exp, thresholds unchanged), require for T
seconds that the track does not stand back up: every sample in (tc, tc + T] has
the (merged) box top still >= 30% of the standing height below the standing top,
or no box at all (hidden); no box taller than 1.55 x its width near the standing
height. The event moves to tc + T. T is chosen on development data only
(synthetic-occlusion train clips and unoccluded CAUCAFall/GMDCSA train clips,
10 Hz): the smallest development false-prompt count, then the most falls within
3 s. It is then locked and every held-out set is reported separately and by group.
"""
import importlib.util
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
spec = importlib.util.spec_from_file_location("fx", "training/experiments/fall_eviora_20261126/fastbox_exp.py")
fx = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fx)
lt = fx.lt
from training import fall_box_candidate as fb  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS  # noqa: E402

TS = (0.0, 0.5, 1.0, 1.5, 2.0)
STILL_LOW = 0.30


def confirmations(t, seq, frames):
    """Every (tc, standing box) the fast rule confirms on one track, in one pass
    (same conditions as fastbox_exp.fast_event, once per qualifying standing sample)."""
    out = set()
    idx = sorted(seq)
    standing = [i for i in idx if (seq[i][3] - seq[i][1]) > fx.STAND_RATIO * (seq[i][2] - seq[i][0])]
    low_cache = {}
    for k, last in enumerate(standing):
        run = [i for i in standing[max(0, k - 20):k + 1] if t[last] - t[i] <= fx.STAND_S]
        if len(run) < fx.STAND_N:
            continue
        st = seq[last]
        hs, ws = st[3] - st[1], st[2] - st[0]
        first_low = None
        for i in idx:
            if i <= last:
                continue
            if first_low is None and t[i] - t[last] > fx.WINDOW_S:
                break
            if first_low is not None and t[i] - first_low > fx.CONFIRM_MAX_S:
                break
            if i not in low_cache:
                others = [list(b[:4]) for b in frames[i] if b[4] >= 0.35 and not np.allclose(b[:4], seq[i])]
                low_cache[i] = fx.merged(list(seq[i]), others)
            box = low_cache[i]
            if box is None:
                continue
            h, w = box[3] - box[1], box[2] - box[0]
            if not ((box[1] - st[1]) >= fx.DROP * hs and abs(box[3] - st[3]) <= fx.BOTTOM * hs
                    and (w / max(h, 1.0)) >= (1 + fx.WIDEN) * (ws / max(hs, 1.0))):
                continue
            if first_low is None:
                first_low = t[i]
            elif t[i] - first_low >= fx.CONFIRM_S:
                out.add((float(t[i]), tuple(st)))
                break
    return sorted(out)


def stays_low(t, seq, tc, s, T):
    if T <= 0:
        return True
    hs = s[3] - s[1]
    if t[-1] - tc < T - 1e-9:
        return False
    for i in range(len(t)):
        if not tc < t[i] <= tc + T + 1e-9:
            continue
        b = seq.get(i)
        if b is None:
            continue
        if b[1] - s[1] < STILL_LOW * hs:
            return False
        if (b[3] - b[1]) > fx.STAND_RATIO * (b[2] - b[0]) and b[1] - s[1] < 0.5 * hs:
            return False
    return True


def clip_events(t, frames, Ts):
    """{T: first event time or None} for one clip."""
    found = {T: None for T in Ts}
    for _, seq in lt.track_all(t, frames, True).items():
        if len(seq) < fx.STAND_N + 2:
            continue
        for tc, st in confirmations(t, seq, frames):
            for T in Ts:
                if stays_low(t, seq, tc, st, T):
                    ev = tc + T
                    if found[T] is None or ev < found[T]:
                        found[T] = ev
    return found


def group_of(r):
    if FOLDER_TO_CLASS.get(r["visionai_label"]) == "falling":
        return "falls"
    if r["source"].startswith("sphar"):
        return "SPHAR outdoor (many people)"
    if r["source"] == "caucafall":
        return "sitting low" if r.get("source_label") == "Sit down" else f"CAUCAFall {r.get('source_label')}"
    labels = {s["label"] for s in r.get("segments") or []}
    return "lying down on purpose" if "sleeping" in labels else "sitting low" if "sitting" in labels else "other ADL"


def load_sets():
    occ = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/occluded.jsonl").read_text().splitlines()]
    sets = {
        "dev: synthetic occlusion (train)": [(r, Path("datasets/prepared/pose-actions/boxes-10hz-occ") / f"{r['sample_id']}.npz") for r in occ if r["split"] == "train"],
        "dev: unoccluded CAUCAFall + GMDCSA (train)": [(json.loads(x), Path("datasets/prepared/pose-actions/boxes-10hz-train") / f"{json.loads(x)['sample_id']}.npz")
                                                      for x in Path("work/occ/train-unoccluded.jsonl").read_text().splitlines()],
        "held out: synthetic occlusion (val)": [(r, Path("datasets/prepared/pose-actions/boxes-10hz-occ") / f"{r['sample_id']}.npz") for r in occ if r["split"] == "val"],
        "held out: unoccluded validation": [(json.loads(x), Path("datasets/prepared/pose-actions/boxes-10hz-val") / f"{json.loads(x)['sample_id']}.npz")
                                            for x in Path("work/occ/val-unoccluded.jsonl").read_text().splitlines()],
    }
    return sets


def evaluate(items, Ts, step=1, eviora=False):
    """{T: per-group results}."""
    gs = {T: defaultdict(lambda: {"n": 0, "prompted": 0, "timely": 0, "lat": []}) for T in Ts}
    for r, path in items:
        if not path.exists():
            continue
        e = np.load(path)
        t, frames = e["t"].astype(np.float64)[::step], e["boxes"][::step]
        events = clip_events(t, frames, Ts)
        if eviora:
            fall = r["visionai_label"] == "falling"
            key, ref, lo, hi = (f"{r['camera_view']} " + ("falls" if fall else f"ADL {r['source_label']}")), r.get("landing_s"), -1.5, 2.0
        else:
            fall = FOLDER_TO_CLASS.get(r["visionai_label"]) == "falling"
            level = r.get("occlusion", {}).get("level", "")
            key, ref, lo, hi = f"{level} {group_of(r)}".strip(), fb.onset_of(r), -0.5, 3.0
        for T, ev in events.items():
            x = gs[T][key]
            x["n"] += 1
            if ev is None:
                continue
            x["prompted"] += 1
            if fall and ref is not None:
                x["lat"].append(round(ev - ref, 2))
                x["timely"] += int(lo <= ev - ref <= hi)
    return {T: {k: {"n": v["n"], "prompted": v["prompted"], "within_3s": v["timely"],
                    "median_latency_s": float(np.median(v["lat"])) if v["lat"] else None} for k, v in sorted(g.items())}
            for T, g in gs.items()}


def totals(res):
    falls = [v for k, v in res.items() if k.endswith("falls")]
    neg = [v for k, v in res.items() if not k.endswith("falls")]
    return sum(v["within_3s"] for v in falls), sum(v["n"] for v in falls), sum(v["prompted"] for v in neg), sum(v["n"] for v in neg)


def main():
    sets = load_sets()
    out = {"dev": {}}
    dev = defaultdict(lambda: [0, 0, 0, 0])
    for name, items in sets.items():
        if not name.startswith("dev"):
            continue
        for T, res in evaluate(items, TS).items():
            out["dev"][f"{name} T={T:g}"] = res
            for j, v in enumerate(totals(res)):
                dev[T][j] += v
    for T in TS:
        print(f"dev T={T:g}: falls within 3 s {dev[T][0]}/{dev[T][1]}, non-fall prompts {dev[T][2]}/{dev[T][3]}", flush=True)
    T = min(TS, key=lambda x: (dev[x][2], -dev[x][0], x))
    out["locked_T"] = T
    print(f"locked T = {T:g} s (fewest development non-fall prompts, then most falls within 3 s)", flush=True)
    for name, items in sets.items():
        if name.startswith("held out"):
            for step, rate in ((1, "10 Hz"), (2, "5 Hz")):
                res = evaluate(items, (0.0, T), step)
                out[f"{name} {rate} (no persistence)"], out[f"{name} {rate}"] = res[0.0], res[T]
                for label, r in (("T=0", res[0.0]), (f"T={T:g}", res[T])):
                    a, b, c, d = totals(r)
                    print(f"{name} {rate} {label}: falls within 3 s {a}/{b}, non-fall prompts {c}/{d}", flush=True)
    ev_rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/eviora.jsonl").read_text().splitlines()]
    items = [(r, Path("datasets/prepared/pose-actions/boxes-20hz-eviora") / f"{r['sample_id']}.npz") for r in ev_rows]
    for step, rate in ((2, "10 Hz"), (3, "6.7 Hz"), (4, "5 Hz")):
        res = evaluate(items, (0.0, T), step, eviora=True)
        out[f"held out: EVIORA {rate} (no persistence)"], out[f"held out: EVIORA {rate}"] = res[0.0], res[T]
    for name in [k for k in out if k.startswith("held out")]:
        print("==", name)
        for k, v in out[name].items():
            print(f"   {k:50s} {v['prompted']}/{v['n']}" + (f" within 3 s {v['within_3s']}, median {v['median_latency_s']}" if k.endswith("falls") else ""), flush=True)
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
