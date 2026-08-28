"""Filter Open Images V7 test-split bbox annotations down to VisionAI's
object-detection targets (Branch D): phone, knife, gun/firearm. This is
annotation-only ingestion -- it does NOT download the underlying images
(would be GBs); it produces a metadata subset (label + bbox + image id +
source URL template) that a later image-download pass can fetch on demand,
and that downstream fusion code can join with detections.

Real, verifiable annotation rows only. Writes 0 rows and reports
INSUFFICIENT_DATA if the source class label IDs aren't present in the
downloaded CSVs (never fabricates matches).

Usage:
    python training/ingest_open_images_objects.py \
        --class-csv datasets/external/open-images/open-images/oidv7-class-descriptions.csv \
        --bbox-csv datasets/external/open-images/open-images/test-annotations-bbox.csv \
        --out datasets/metadata/open-images.objects.jsonl
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

TARGET_CLASSES = {
    "Mobile phone": "phone",
    "Telephone": "phone",
    "Knife": "knife",
    "Handgun": "gun",
    "Rifle": "gun",
    "Shotgun": "gun",
}


def load_class_map(path: Path) -> dict[str, str]:
    label_to_display: dict[str, str] = {}
    with path.open(encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            if row["DisplayName"] in TARGET_CLASSES:
                label_to_display[row["LabelName"]] = TARGET_CLASSES[row["DisplayName"]]
    return label_to_display


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--class-csv", required=True, type=Path)
    parser.add_argument("--bbox-csv", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    label_map = load_class_map(args.class_csv)
    if not label_map:
        print(json.dumps({"status": "INSUFFICIENT_DATA", "reason": "no target class label IDs found in class-descriptions CSV"}))
        return

    args.out.parent.mkdir(parents=True, exist_ok=True)
    counts: dict[str, int] = {v: 0 for v in set(label_map.values())}
    written = 0
    with args.bbox_csv.open(encoding="utf-8") as f_in, args.out.open("w", encoding="utf-8") as f_out:
        reader = csv.DictReader(f_in)
        for row in reader:
            visionai_class = label_map.get(row["LabelName"])
            if visionai_class is None:
                continue
            rec = {
                "sample_id": f"oiv7_{row['ImageID']}_{row['LabelName']}_{written}",
                "source": "open-images-v7",
                "source_dataset": "Open Images V7 (test split)",
                "source_label": row["LabelName"],
                "visionai_label": visionai_class,
                "media_type": "image_bbox_annotation",
                "image_id": row["ImageID"],
                "image_url_hint": f"https://s3.amazonaws.com/open-images-dataset/test/{row['ImageID']}.jpg",
                "bbox_normalized": {
                    "x_min": float(row["XMin"]), "x_max": float(row["XMax"]),
                    "y_min": float(row["YMin"]), "y_max": float(row["YMax"]),
                },
                "is_occluded": row["IsOccluded"] == "1",
                "is_truncated": row["IsTruncated"] == "1",
                "is_group_of": row["IsGroupOf"] == "1",
                "license": "CC BY 2.0 (Open Images V7 annotations); underlying images individually licensed, see image page",
                "review_status": "unreviewed",
                "notes": "Annotation-only ingest; image bytes not yet downloaded. Do not use for training until images are fetched and reviewed.",
            }
            f_out.write(json.dumps(rec, ensure_ascii=False) + "\n")
            counts[visionai_class] += 1
            written += 1

    print(json.dumps({"status": "DONE" if written else "INSUFFICIENT_DATA", "rows_written": written, "counts": counts}))


if __name__ == "__main__":
    main()
