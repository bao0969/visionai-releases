"""The shipped fast box-drop hint (main 8443979) on HAR Politehnica deliberate lowering.

Rule unchanged (Codex's fast-box thresholds + stays low 2 s; Python reference
parity-tested against lib/ai/fast-drop-check.ts). People are split dev/test by a
fixed hash (fetch_har_politehnica.py). Both halves are reported per action and per
camera at 10 Hz and 5 Hz; the test half is scored once here and not used to design
anything; the dev half may be used to design a later signal.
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
BOXES = Path("datasets/prepared/pose-actions/boxes-10hz-harpoli")


def main():
    rows = [json.loads(line) for line in Path("behavior-dataset/manifests-sealed/har-politehnica.jsonl").read_text().splitlines()]
    out, hits = {}, []
    for step, rate in ((1, "10 Hz"), (2, "5 Hz")):
        g = defaultdict(lambda: {"n": 0, "prompted": 0})
        for r in rows:
            p = BOXES / f"{r['sample_id']}.npz"
            if not p.exists():
                continue
            e = np.load(p)
            ev = pe.clip_events(e["t"].astype(np.float64)[::step], e["boxes"][::step], (T,))[T]
            for key in (f"{r['split']} {r['source_label']}", f"{r['split']} {r['source_label']} {r['camera_id']}", f"{r['split']} all"):
                g[key]["n"] += 1
                g[key]["prompted"] += int(ev is not None)
            if ev is not None:
                hits.append({"rate": rate, "sample_id": r["sample_id"], "split": r["split"], "t": round(ev, 2)})
        out[rate] = dict(sorted(g.items()))
        print("==", rate)
        for k, v in out[rate].items():
            print(f"   {k:45s} {v['prompted']}/{v['n']}", flush=True)
    out["hints"] = hits
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
