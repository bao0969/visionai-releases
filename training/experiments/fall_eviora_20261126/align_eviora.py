"""Landing time in each untrimmed EVIORA video, and a manifest for the subset.

The trimmed "falling" segment runs from the start of the recording's standing
phase to the moment the person lies on the floor (checked on contact sheets:
SA12_A07_T01 stands until ~2.2 s, falls, lies from ~3.0 s; segment 0-3.03 s).
So its END is the reliable reference: landing_s = segment start + duration. Its first
frames are matched against the untrimmed video of the same camera (grey 64x36
thumbnails, mean squared difference over 5 consecutive frames); the best offset
is the fall start. A match whose error is not clearly the lowest (best >= 0.5 x
the median) leaves the fall start unknown, and that trial is not timed.
Writes behavior-dataset/manifests-sealed/eviora.jsonl (evaluation only).
"""
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path("datasets/external/eviora")


def thumbs(path, limit=None):
    cap = cv2.VideoCapture(str(path))
    fps = cap.get(cv2.CAP_PROP_FPS) or 60.0
    out = []
    while True:
        ok, frame = cap.read()
        if not ok or (limit and len(out) >= limit):
            break
        out.append(cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (64, 36), interpolation=cv2.INTER_AREA).astype(np.float32))
    cap.release()
    return np.array(out), fps


def offset(untrimmed, segment):
    full, fps = thumbs(untrimmed)
    seg, _ = thumbs(segment, limit=5)
    if len(seg) < 5 or len(full) < 5:
        return None, None
    errs = np.array([np.mean((full[i:i + 5] - seg) ** 2) for i in range(len(full) - 4)])
    best = int(np.argmin(errs))
    quality = float(errs[best] / max(np.median(errs), 1e-6))
    return (best / fps if quality < 0.5 else None), quality


def main():
    rows = json.loads((ROOT / "subset.json").read_text())
    out = []
    for r in rows:
        fall = r["act"] in ("A06", "A07", "A08")
        for view in ("fv", "ov"):
            media = ROOT / r[view]
            if not media.exists():
                continue
            onset, quality = (None, None)
            seg = r.get(f"fall_seg_{view}")
            if fall and seg and (ROOT / seg).exists():
                onset, quality = offset(media, ROOT / seg)
            out.append({
                "sample_id": f"eviora.{r['subject']}_{r['act']}_T{r['trial']:02d}.{view.upper()}", "source": "eviora",
                "source_dataset": "EVIORA-HAR (Zenodo 22239523)", "source_url": "https://zenodo.org/records/22239523",
                "source_label": r["activity"], "visionai_label": "falling" if fall else "normal", "media_path": media.as_posix(),
                "media_type": "video", "camera_view": view.upper(), "person_id": r["subject"], "split": "eval",
                "first_fall_s": None, "segment_start_s": None if onset is None else round(onset, 3),
                "landing_s": None if onset is None else round(onset + r.get("fall_seg_duration", 0.0), 3),
                "onset_match_quality": quality,
                "license": "CC BY-NC 4.0 (evaluation only)",
            })
    Path("behavior-dataset/manifests-sealed/eviora.jsonl").write_text("".join(json.dumps(x) + "\n" for x in out))
    falls = [x for x in out if x["visionai_label"] == "falling"]
    print(json.dumps({"videos": len(out), "falls": len(falls), "falls_timed": sum(x["landing_s"] is not None for x in falls)}))


if __name__ == "__main__":
    main()
