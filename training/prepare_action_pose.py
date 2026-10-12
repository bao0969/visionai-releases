"""Prepare MediaPipe/tracked COCO17 clips for the pretrained MMAction2 STGCN++ candidate."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from training.action_pose_bridge import build_action_clip


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--single-person-reviewed", action="store_true", help="explicitly attest the untracked legacy clip contains the same single person throughout")
    args = parser.parse_args(argv)
    if args.output.exists():
        parser.error("output already exists; use a new file")
    try:
        payload = json.loads(args.input.read_text(encoding="utf-8"))
        if args.single_person_reviewed:
            payload["single_person_reviewed"] = True
        clip = build_action_clip(payload)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(clip.to_json(), ensure_ascii=False, allow_nan=False), encoding="utf-8")
    print(json.dumps({"status": "PREPARED_RESEARCH_CLIP", "quality": clip.quality,
                      "shape": list(clip.keypoint.shape), "alerts_enabled": False}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
