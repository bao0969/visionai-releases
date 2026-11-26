"""NOT CLEAN: the raised-surface veto (A/B from train, threshold re-locked on
validation; raised_veto.py) applied once to the already opened UB-SuitFall test.
Information only - nothing is tuned on it. Run from the repository root after
raised_veto.py has written its JSON: python .../veto_ubsuitfall.py veto.json out.json
"""
import importlib.util
import json
import sys
from pathlib import Path

sys.path.insert(0, ".")
spec = importlib.util.spec_from_file_location("rv", "training/experiments/fall_lying_20261126/raised_veto.py")
rv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rv)
from training.fall_box_candidate import TIMELY_AFTER_S, TIMELY_BEFORE_S, onset_of, records  # noqa: E402

rv.ly.POSES = Path("datasets/prepared/pose-actions/poses-3hz-ubsuitfall")
rv.ly.BOXES = Path("datasets/prepared/pose-actions/boxes-3hz-ubsuitfall")
veto = json.loads(Path(sys.argv[1]).read_text())
a, b = veto["veto"]["A_floor_gap"], veto["veto"]["B_bottom_rise"]
model, lock = rv.load_model()
rows = []
for r in records(splits=("test",), manifests=[Path("behavior-dataset/manifests-sealed/ubsuitfall.jsonl")]):
    w = rv.clip_windows(model, r)
    rows.append((r, w))
out = {}
for name, th, aa, bb in (("v2 locked, no veto", lock["threshold"], 9.0, 9.0),
                         ("v2 + veto, re-locked threshold", veto["v2 + veto, re-locked threshold"]["threshold"], a, b)):
    res = {}
    for r, w in rows:
        ev = rv.first_event(w, th, aa, bb)
        key = ("fall:" if r["visionai_label"] == "falling" else "adl:") + r["source_label"]
        g = res.setdefault(key, {"n": 0, "events": 0, "timely": 0})
        g["n"] += 1
        g["events"] += ev is not None
        on = onset_of(r)
        g["timely"] += bool(ev is not None and on is not None and on - TIMELY_BEFORE_S <= ev <= on + TIMELY_AFTER_S)
    falls = [v for k, v in res.items() if k.startswith("fall:")]
    adls = [v for k, v in res.items() if k.startswith("adl:")]
    out[name] = {"threshold": th, "falls": f"{sum(v['events'] for v in falls)}/{sum(v['n'] for v in falls)}",
                 "timely_3s": sum(v["timely"] for v in falls),
                 "false": f"{sum(v['events'] for v in adls)}/{sum(v['n'] for v in adls)}", "by_activity": res}
print(json.dumps(out, indent=1))
if len(sys.argv) > 2:
    Path(sys.argv[2]).write_text(json.dumps(out, indent=1))
