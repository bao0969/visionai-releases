"""Score the frozen fall candidates once on Le2i + HQFDS (protocol amendment 1).

Candidates: v2 (reports/fall-box-20261126/lock.json) and v2 + bed veto
(reports/fall-lying-20261126/veto-lock.json). Both run on the same windows
(lying_exp.clip_rows reproduces fall_box_candidate's v2 windows exactly and adds
the descent features the veto reads). Reports recall, 3 s timing where onsets
exist, early alarms and false alarms overall, per source, per room/camera and
per ADL class. Run from the repository root:

    python training/experiments/fall_clean2_20261126/evaluate_clean.py OUT.json
"""
from __future__ import annotations

import importlib.util
import json
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, ".")
spec = importlib.util.spec_from_file_location("rv", "training/experiments/fall_lying_20261126/raised_veto.py")
rv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rv)
from training.fall_box_candidate import TIMELY_AFTER_S, TIMELY_BEFORE_S, onset_of, records  # noqa: E402

rv.ly.POSES = Path("datasets/prepared/pose-actions/poses-3hz-clean2")
rv.ly.BOXES = Path("datasets/prepared/pose-actions/boxes-3hz-clean2")
MANIFESTS = [Path("behavior-dataset/manifests-sealed/le2i.jsonl"), Path("behavior-dataset/manifests-sealed/hqfds.jsonl")]


def groups(r: dict) -> list[str]:
    keys = [f"source:{r['source']}"]
    if r.get("camera_view"):
        keys.append(f"view:{r['source']}:{r['camera_view']}")
    if r["visionai_label"] != "falling" and r["source"] == "le2i":
        for segment in {s["label"] for s in r.get("segments") or []}:
            keys.append(f"adl-contains:{segment}")
    return keys


def summarise(rows):
    falls = [x for x in rows if x["fall"]]
    neg = [x for x in rows if not x["fall"]]
    timed = [x for x in falls if x["onset"] is not None]
    timely = [x for x in timed if x["event"] is not None and x["onset"] - TIMELY_BEFORE_S <= x["event"] <= x["onset"] + TIMELY_AFTER_S]
    early = [x for x in timed if x["event"] is not None and x["event"] < x["onset"] - TIMELY_BEFORE_S]
    caught = [x for x in falls if x["event"] is not None]
    false = [x for x in neg if x["event"] is not None]
    return {"fall_clips": len(falls), "caught": len(caught), "recall": round(len(caught) / len(falls), 4) if falls else None,
            "falls_with_onset": len(timed), "timely_3s": len(timely), "early": len(early),
            "negative_clips": len(neg), "false_clips": len(false), "false_rate": round(len(false) / len(neg), 4) if neg else None,
            "false_ids": [x["id"] for x in false]}


def main() -> int:
    model, lock = rv.load_model()
    veto = json.loads(Path("reports/fall-lying-20261126/veto-lock.json").read_text())
    candidates = {"v2": (lock["threshold"], 9.0, 9.0),
                  "v2+bed-veto": (veto["threshold"], veto["veto_floor_gap_min"], veto["veto_bottom_rise_min"])}
    recs = list(records(splits=("test",), manifests=MANIFESTS))
    windows = {r["sample_id"]: rv.clip_windows(model, r) for r in recs}
    out = {"locks": {"v2": lock, "v2+bed-veto": veto}, "clips": len(recs)}
    for name, (th, a, b) in candidates.items():
        rows = []
        for r in recs:
            ev = rv.first_event(windows[r["sample_id"]], th, a, b)
            rows.append({"id": r["sample_id"], "fall": r["visionai_label"] == "falling", "onset": onset_of(r), "event": ev,
                         "groups": groups(r), "windows": len(windows[r["sample_id"]])})
        by = defaultdict(list)
        for x in rows:
            for g in x["groups"]:
                by[g].append(x)
        out[name] = {"overall": summarise(rows), "by": {k: summarise(v) for k, v in sorted(by.items())},
                     "clips": [{k: x[k] for k in ("id", "fall", "onset", "event", "windows")} for x in rows]}
    text = json.dumps(out, indent=1)
    Path(sys.argv[1]).write_text(text) if len(sys.argv) > 1 else print(text)
    for name in candidates:
        o = out[name]["overall"]
        print(name, json.dumps({k: o[k] for k in ("caught", "fall_clips", "timely_3s", "falls_with_onset", "early", "false_clips", "negative_clips")}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
