"""Evaluate against untouched source holdouts and actual candidate training rows."""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from pathlib import Path

from training.evaluate_knife_candidates import leakage_check
from training.prepare_knife_public_pilot import audit_records, source_path, validate_labels
from training.prepare_knife_v2_dataset import difference_hash


def fill_ancestry_hashes(rows: list[dict], original: list[dict], source: Path,
                         recovered_images: Path | None) -> tuple[list[dict], int]:
    """Legacy Open Images ancestry omitted dHashes; never skip it silently."""
    originals = {r["sha256"]: r for r in original}
    result, filled = [], 0
    for row in rows:
        if row.get("dhash"):
            result.append(row)
            continue
        known = originals.get(row["sha256"])
        if known is not None:
            image = source_path(source, known["image"])
        elif recovered_images is not None:
            image = source_path(recovered_images, row["image"])
        else:
            raise ValueError("base training dHash missing; recover original image before evaluation")
        if hashlib.sha256(image.read_bytes()).hexdigest() != row["sha256"]:
            raise ValueError("base training image does not match its original SHA-256")
        dhash = difference_hash(image)
        if dhash is None:
            raise ValueError("base training image hashing failed")
        result.append({**row, "dhash": dhash})
        filled += 1
    return result, filled


def prepare(source: Path, trained: Path, output: Path, recovered_images: Path | None = None,
            base_training_manifest: Path | None = None) -> dict:
    if output.exists():
        raise ValueError("preserve existing bundles; choose a new directory")
    original = json.loads((source / "split_manifest.json").read_text(encoding="utf-8"))
    candidate = json.loads((trained / "split_manifest.json").read_text(encoding="utf-8"))
    training = [r for r in candidate["records"] if r["split"] == "train"]
    ancestry = []
    filled = 0
    if base_training_manifest is not None:
        ancestry = [r for r in json.loads(base_training_manifest.read_text(encoding="utf-8"))["records"]
                    if r["split"] == "train"]
        ancestry, filled = fill_ancestry_hashes(ancestry, original["records"], source, recovered_images)
    holdouts = [r for r in original["records"] if r["split"] in ("val", "test")]
    records = ancestry + training + holdouts
    audit_records(records)
    # Include transformed dHashes, not just the unmodified source data's audit.
    result = {**original, "records": records, "candidate_training_root": str(trained.resolve()),
              "exact_hash_image_recoveries": [],
              "base_training_dhash_coverage": {"images": len(ancestry),
                  "with_dhash": sum(bool(r.get("dhash")) for r in ancestry), "computed_missing": filled},
              "base_training_manifest_sha256": hashlib.sha256(base_training_manifest.read_bytes()).hexdigest()
                  if base_training_manifest is not None else None,
              "scope": "native public holdouts; candidate's actual training provenance",
              "candidate_training_manifest_sha256": hashlib.sha256((trained / "split_manifest.json").read_bytes()).hexdigest()}
    result["leakage"] = {split: leakage_check(result, split) for split in ("val", "test")}
    if not all(x["clean"] for x in result["leakage"].values()):
        raise ValueError("actual candidate training rows overlap the protected holdout")
    output.mkdir(parents=True)
    for row in holdouts:
        for key in ("image", "label"):
            origin = source_path(source, row[key])
            if key == "label":
                validate_labels(origin.read_text(encoding="utf-8"), row["boxes"])
            if key == "image" and hashlib.sha256(origin.read_bytes()).hexdigest() != row["sha256"]:
                if recovered_images is None:
                    raise ValueError(f"protected source image changed: {row['image']}")
                replacement = source_path(recovered_images, row[key])
                if hashlib.sha256(replacement.read_bytes()).hexdigest() != row["sha256"]:
                    raise ValueError("recovered image does not match original protected SHA-256")
                result["exact_hash_image_recoveries"].append({"image": row["image"],
                    "changed_sha256": hashlib.sha256(origin.read_bytes()).hexdigest(),
                    "restored_sha256": row["sha256"]})
                origin = replacement
            target = output / row[key]
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(origin, target)
    # Training rows are needed for leakage checking, not inference; the trainer
    # dataset itself remains elsewhere and never contains these test images.
    result["summary"] = {"actual_training_images": len(training),
                         "base_training_provenance_images": len(ancestry),
                         "native_val_images": sum(r["split"] == "val" for r in holdouts),
                         "native_test_images": sum(r["split"] == "test" for r in holdouts)}
    (output / "split_manifest.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--trained-data", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--recovered-images", type=Path,
                        help="mirror of original relative paths; replacements must match protected SHA-256 exactly")
    parser.add_argument("--base-training-manifest", type=Path,
                        help="training provenance of a warm-start checkpoint; include it in leakage checks")
    args = parser.parse_args()
    try:
        result = prepare(args.source, args.trained_data, args.out, args.recovered_images, args.base_training_manifest)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print(json.dumps({"status": "PUBLIC_EVALUATION_BUNDLE_CREATED", "summary": result["summary"],
                      "leakage": result["leakage"]}))


if __name__ == "__main__":
    main()
