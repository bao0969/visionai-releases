"""Validation-only: what would owner-drawn rest zones do on GMDCSA-24 (subjects s3, s4)?

Zones were drawn once from a still frame of each room (1280x720), before looking
at any score: s3 = the floor mat (x 100-1000, y 560-720), s4 = the bed incl. a
person lying on it (x 128-680, y 300-500). A v2 fall event (locked model and
threshold) is suppressed when the event person's hip centre, or the bottom
centre of their detector box, is inside the room's zone at the event or up to
1 s after it. Reports falls kept and alarms removed per class.
"""
import hashlib
import json
import pickle
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, ".")
from training import fall_box_candidate as fb  # noqa: E402

ZONES = {"s3": (100, 560, 1000, 720), "s4": (128, 300, 680, 500)}


def inside(zone, x, y):
    x1, y1, x2, y2 = zone
    return x1 <= x <= x2 and y1 <= y <= y2


def main() -> int:
    lock = json.loads(Path("reports/fall-box-20261126/lock.json").read_text())
    payload = Path("reports/fall-box-20261126/model.pkl").read_bytes()
    assert hashlib.sha256(payload).hexdigest() == lock["model_sha256"]
    model = pickle.loads(payload)
    recs = [r for r in fb.records(splits=("val",)) if r["source"] == "gmdcsa24"]
    clips = fb.score_clips(model, recs)
    by = defaultdict(lambda: {"n": 0, "event": 0, "suppressed": 0})
    detail = []
    for r, c in zip(recs, clips, strict=True):
        room = r["sample_id"].split(".")[1]
        labels = {s["label"] for s in r.get("segments") or []}
        cls = "fall" if r["visionai_label"] == "falling" else ("lie-down/up" if "sleeping" in labels else "exercise" if "exercising" in labels else "other ADL")
        key = f"{room}:{cls}"
        by[key]["n"] += 1
        hits = sorted((end, slot) for p, end, slot in c["windows"] if p > lock["threshold"])
        if not hits:
            continue
        by[key]["event"] += 1
        end, slot = hits[0]
        d = np.load(fb.POSES / f"{r['sample_id']}.npz")
        e = np.load(fb.BOXES / f"{r['sample_id']}.npz")
        t = d["t"].astype(float)
        sel = (t >= end - 1e-6) & (t <= end + 1.0)
        zone = ZONES[room]
        hit = False
        for i in np.flatnonzero(sel):
            kp = d["kp"][i, slot]
            if d["present"][i, slot] and kp[23, 2] >= 0.3 and kp[24, 2] >= 0.3:
                hit |= inside(zone, (kp[23, 0] + kp[24, 0]) / 2, (kp[23, 1] + kp[24, 1]) / 2)
            for b in e["boxes"][i]:
                if b[4] >= 0:
                    hit |= inside(zone, (b[0] + b[2]) / 2, b[3]) and inside(zone, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2)
        by[key]["suppressed"] += int(hit)
        detail.append({"id": r["sample_id"], "class": cls, "event_s": float(end), "in_zone": bool(hit)})
    out = {"zones": ZONES, "by_room_class": dict(sorted(by.items())), "events": detail}
    print(json.dumps(out["by_room_class"], indent=1))
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(out, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
