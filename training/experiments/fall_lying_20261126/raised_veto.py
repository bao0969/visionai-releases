"""Validation-only: veto fall events when the person lies on a raised surface.

Uses the locked candidate v2 model unchanged (reports/fall-box-20261126). For
each window of each tracked person it computes floor_gap (highest body point
above the standing feet line, in standing heights) and bottom_rise (lowest
body point above that line) from lying_exp.descent_features. When the detector
has no box for that person in the window, the person's last values are carried
for up to CARRY_S seconds (the live tracker also keeps a box). A window raises
a fall event only if P(fall) > threshold and NOT (floor_gap >= A and
bottom_rise >= B): someone lying on a bed or sofa keeps the whole body above
the floor they stood on, a fall to the floor does not.

A and B are chosen on the TRAIN split from window features only (no model
scores; the model has seen those clips): deliberate lie-down windows of
GMDCSA-24 vs fall windows, at most 2% of train fall windows covered. The
P threshold is then re-locked at <= 2% of the 325 validation non-fall clips.
Usage: python training/experiments/fall_lying_20261126/raised_veto.py [out.json]
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import pickle
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
from training.fall_box_candidate import TIMELY_AFTER_S, TIMELY_BEFORE_S, onset_of, records  # noqa: E402
from training.train_pose_action import FOLDER_TO_CLASS  # noqa: E402

spec = importlib.util.spec_from_file_location("ly", "training/experiments/fall_lying_20261126/lying_exp.py")
ly = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ly)

LOCK = Path("reports/fall-box-20261126")
CARRY_S = 3.0
FALSE_CAP = 0.02


def load_model():
    lock = json.loads((LOCK / "lock.json").read_text())
    payload = (LOCK / "model.pkl").read_bytes()
    assert hashlib.sha256(payload).hexdigest() == lock["model_sha256"]
    return pickle.loads(payload), lock


def carried(rows):
    """(gap, rise, has) per row, carrying a person's last box values for CARRY_S."""
    last, out = {}, []
    for x, _, _, slot, end in rows:
        d = x[-ly.DESC:]
        if d[-1] == 1.0:
            last[slot] = (float(d[0]), float(d[1]), end)
            out.append((float(d[0]), float(d[1]), True))
        elif slot in last and end - last[slot][2] <= CARRY_S:
            out.append((last[slot][0], last[slot][1], True))
        else:
            out.append((0.0, 0.0, False))
    return out


def clip_windows(model, record):
    rows = ly.clip_rows(record, 0) or []
    if not rows:
        return []
    X = np.array([x for x, *_ in rows])
    p = model.predict_proba(X[:, : X.shape[1] - ly.DESC])[:, 1]
    return [(float(pi), end, gap, rise, has) for pi, (_, _, _, _, end), (gap, rise, has) in zip(p, rows, carried(rows), strict=True)]


def first_event(windows, th, a, b):
    hits = [end for p, end, gap, rise, has in windows if p > th and not (has and gap >= a and rise >= b)]
    return min(hits) if hits else None


def choose_veto():
    """A, B from train window features: lie-down windows vs fall windows (slot 0, cadence draw 0)."""
    lie, fall = [], []
    for r in records(splits=("train",)):
        if r.get("trainable") is False or r["source"] not in ("gmdcsa24", "caucafall", "shreeya"):
            continue
        rows = ly.clip_rows(r, 0) or []
        for (x, label, lying, slot, _), (gap, rise, has) in zip(rows, carried(rows), strict=True):
            if slot != 0 or not has:
                continue
            if label == "falling":
                fall.append((gap, rise))
            elif lying:
                lie.append((gap, rise))
    lie, fall = np.array(lie), np.array(fall)
    best = None
    for a in np.arange(0.30, 0.90, 0.01):
        for b in np.arange(0.00, 0.60, 0.01):
            covered_fall = float(np.mean((fall[:, 0] >= a) & (fall[:, 1] >= b)))
            if covered_fall > FALSE_CAP:
                continue
            covered_lie = float(np.mean((lie[:, 0] >= a) & (lie[:, 1] >= b)))
            key = (covered_lie, -covered_fall, a, b)
            if best is None or key > best[0]:
                best = (key, round(float(a), 2), round(float(b), 2), covered_lie, covered_fall)
    return {"A_floor_gap": best[1], "B_bottom_rise": best[2], "train_lie_windows": int(len(lie)),
            "train_lie_windows_covered": round(best[3], 3), "train_fall_windows": int(len(fall)),
            "train_fall_windows_covered": round(best[4], 4)}


def main() -> int:
    model, lock = load_model()
    veto = choose_veto()
    a, b = veto["A_floor_gap"], veto["B_bottom_rise"]
    val = []
    for r in records(splits=("val",)):
        val.append((r["sample_id"], FOLDER_TO_CLASS[r["visionai_label"]] == "falling", onset_of(r), clip_windows(model, r)))
    neg = sum(not f for _, f, _, _ in val)

    def stats(th, aa, bb):
        caught, timely, early, false = [], [], [], []
        for sid, fall, onset, w in val:
            ev = first_event(w, th, aa, bb)
            if ev is None:
                continue
            if not fall:
                false.append(sid)
                continue
            caught.append(sid)
            if onset is not None and onset - TIMELY_BEFORE_S <= ev <= onset + TIMELY_AFTER_S:
                timely.append(sid)
            if onset is not None and ev < onset - TIMELY_BEFORE_S:
                early.append(sid)
        return caught, timely, early, false

    cands = sorted({p for _, _, _, w in val for p, *_ in w})
    relocked = next(th for th in cands if len(stats(th, a, b)[3]) <= int(FALSE_CAP * neg))
    result = {"veto": veto, "carry_s": CARRY_S}
    for name, th, aa, bb in (("v2 locked, no veto", lock["threshold"], 9.0, 9.0),
                             ("v2 + veto, v2 threshold", lock["threshold"], a, b),
                             ("v2 + veto, re-locked threshold", relocked, a, b)):
        caught, timely, early, false = stats(th, aa, bb)
        result[name] = {"threshold": th, "falls": f"{len(caught)}/{sum(f for _, f, _, _ in val)}",
                        "timely_3s": len(timely), "early": len(early), "false": f"{len(false)}/{neg}",
                        "lie_down_flagged": f"{len([s for s in false if s in ly.LIE_IDS])}/{len(ly.LIE_IDS)}",
                        "false_ids": false}
    print(json.dumps(result, indent=1))
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(result, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
