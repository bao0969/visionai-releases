"""Write non-training pose streams for the exact TypeScript trial runtime evaluator.

Use the same seeded browser cadence as train_pose_action. No interpolation of
missing skeletons: null slots are passed through to reset temporal confirmation.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from training.train_pose_action import FOLDER_TO_CLASS, _views


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, action="append", required=True)
    parser.add_argument("--poses", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--splits", default="val,test,benchmark",
                        help="comma-separated splits to write; the sealed fall test is written separately and only at the end")
    args = parser.parse_args(argv)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    wanted = set(args.splits.split(",")) - {"train"}
    count = 0
    with args.out.open("w", encoding="utf-8") as handle:
        for manifest in args.manifest:
            for line in manifest.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                row = json.loads(line)
                if row["split"] not in wanted or row["visionai_label"] not in FOLDER_TO_CLASS:
                    continue
                path = args.poses / f"{row['sample_id']}.npz"
                if not path.exists():
                    continue
                with np.load(path) as data:
                    kp, present, t = _views(data, row["sample_id"], "browser", 0)
                    frames = [{"captureTimeMs": float(at * 1000), "observations": [
                        {"trackId": slot, "skeleton": np.nan_to_num(kp[i, slot]).tolist()
                         if present[i, slot] else None} for slot in range(kp.shape[1])]} for i, at in enumerate(t)]
                handle.write(json.dumps({"sample_id": row["sample_id"], "source": row["source"],
                    "split": row["split"], "truth": FOLDER_TO_CLASS[row["visionai_label"]],
                    "media_path": row["media_path"], "frames": frames}, separators=(",", ":")) + "\n")
                count += 1
    print(json.dumps({"clips": count, "bytes": args.out.stat().st_size}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
