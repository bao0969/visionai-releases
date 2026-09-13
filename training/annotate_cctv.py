#!/usr/bin/env python
"""Interactive CLI annotation tool for CCTV golden-set candidates.

Reads candidates from `ingest_cctv.py` output and produces reviewed
golden-set JSONL matching the `evaluate_golden_cctv.py` schema.

Usage:
    python training/annotate_cctv.py \
        --candidates datasets/golden-cctv/candidates.jsonl \
        --out datasets/golden-cctv/manifest.jsonl \
        --reviewer reviewer-name

Controls:
    [Enter]  accept default / next
    [b]      behavior: posture / phone_use / knife
    [p]      positive label (standing/sitting/using_phone/not_using_phone/knife)
    [n]      negative (no knife / not_using_phone)
    [a]      ambiguous (exclude from strict scoring)
    [d]      distance: near/medium/far/unknown
    [o]      occlusion: none/partial/heavy/unknown
    [l]      lighting: daylight/indoor/low_light/backlit/mixed/unknown
    [t]      add error tag
    [s]      skip (keep as pending)
    [q]      quit and save progress
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

BEHAVIORS = ["posture", "phone_use", "knife"]
POSTURE_LABELS = ["standing", "sitting"]
PHONE_LABELS = ["using_phone", "not_using_phone"]
KNIFE_LABELS = ["knife"]
DISTANCE_BUCKETS = ["near", "medium", "far", "unknown"]
OCCLUSION_BUCKETS = ["none", "partial", "heavy", "unknown"]
LIGHTING_BUCKETS = ["daylight", "indoor", "low_light", "backlit", "mixed", "unknown"]
ERROR_TAGS = {
    "posture": ["standing_predicted_sitting", "sitting_predicted_standing", "transition_frame",
                "partial_body", "occluded_legs", "unusual_camera_angle"],
    "phone_use": ["hand_near_face", "holding_unrelated_object", "phone_visible_not_used",
                  "multiple_person_confusion", "track_switch", "distant_person"],
    "knife": ["scissors", "tools", "metal_object", "kitchen_utensil", "phone_remote_shape",
              "partial_knife", "low_light", "small_object", "hand_occlusion"],
}


def _load_candidates(path: Path) -> list[dict]:
    candidates = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            candidates.append(json.loads(line))
        except json.JSONDecodeError as exc:
            print(f"Warning: line {line_number} invalid JSON: {exc}", file=sys.stderr)
    return candidates


def _save_reviewed(path: Path, reviewed: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for record in reviewed:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")


def _prompt_choice(prompt: str, choices: list[str], default: Optional[str] = None) -> str:
    if default and default in choices:
        prompt = f"{prompt} [{default}]: "
    else:
        prompt = f"{prompt}: "
    while True:
        try:
            value = input(prompt).strip()
        except (EOFError, KeyboardInterrupt):
            return "quit"
        if not value and default:
            return default
        if value in choices:
            return value
        print(f"  Invalid. Choices: {', '.join(choices)}")


def _prompt_bbox() -> list[float]:
    print("  Enter bounding box [x1 y1 x2 y2] (pixel coordinates, x2>x1, y2>y1):")
    while True:
        try:
            line = input("  bbox: ").strip()
        except (EOFError, KeyboardInterrupt):
            return []
        if not line:
            return []
        parts = line.split()
        if len(parts) != 4:
            print("  Need exactly 4 numbers")
            continue
        try:
            x1, y1, x2, y2 = map(float, parts)
            if x2 > x1 and y2 > y1:
                return [x1, y1, x2, y2]
            print("  Must have x2 > x1 and y2 > y1")
        except ValueError:
            print("  All values must be numbers")


def _prompt_tags(existing: list[str]) -> list[str]:
    tags = set(existing)
    while True:
        print(f"  Current tags: {sorted(tags) if tags else '(none)'}")
        print("  Add tag (empty to finish, 'list' to see suggestions):")
        try:
            value = input("  tag: ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if not value:
            break
        if value == "list":
            print(f"  Suggestions: {', '.join(ERROR_TAGS.get(behavior, []))}")
            continue
        tags.add(value)
    return sorted(tags)


def annotate_candidate(candidate: dict, reviewer: str) -> Optional[dict]:
    print("\n" + "=" * 60)
    print(f"Sample: {candidate['sample_id']}")
    print(f"Video:  {candidate['video_id']} @ {candidate['timestamp_ms']} ms")
    print(f"Media:  {candidate['media_path']}")
    print("=" * 60)

    # Select behavior
    global behavior
    behavior = _prompt_choice("Behavior", BEHAVIORS, candidate.get("behavior_candidates", ["posture"])[0])
    if behavior == "quit":
        return "quit"

    # Ground truth label
    if behavior == "posture":
        labels = POSTURE_LABELS + ["ambiguous"]
        default = "ambiguous"
    elif behavior == "phone_use":
        labels = PHONE_LABELS + ["ambiguous"]
        default = "ambiguous"
    else:
        labels = KNIFE_LABELS + ["negative", "ambiguous"]
        default = "negative"

    label = _prompt_choice("Ground truth label", labels, default)
    if label == "quit":
        return "quit"

    if label == "ambiguous":
        ground_truth = []
        prediction = []
        review_status = "ambiguous"
    else:
        review_status = "approved"

        # Person/track ID for posture/phone
        person_id = track_id = None
        if behavior != "knife":
            person_id = input("  person_id: ").strip() or f"person-{candidate['sample_id']}"
            track_id = input("  track_id (optional): ").strip() or None

        # Bounding box
        print("  Draw/enter person or knife bounding box:")
        bbox = _prompt_bbox()
        if not bbox:
            print("  Bounding box required for reviewed samples")
            return None

        ground_truth = [{
            "label": label,
            "bbox": bbox,
            "person_id": person_id,
            "track_id": track_id,
        }]

        # Prediction left empty for now (populated by separate prediction step)
        prediction = []

    # Camera metadata
    print("\n  Camera metadata (bucket labels):")
    camera = candidate.get("camera", {}).copy()
    camera["distance"] = _prompt_choice("  Distance", DISTANCE_BUCKETS, camera.get("distance", "unknown"))
    if camera["distance"] == "quit":
        return "quit"
    camera["occlusion"] = _prompt_choice("  Occlusion", OCCLUSION_BUCKETS, camera.get("occlusion", "unknown"))
    if camera["occlusion"] == "quit":
        return "quit"
    camera["lighting"] = _prompt_choice("  Lighting", LIGHTING_BUCKETS, camera.get("lighting", "unknown"))
    if camera["lighting"] == "quit":
        return "quit"
    camera["camera_id"] = input(f"  camera_id [{camera.get('camera_id', 'unknown')}]: ").strip() or camera.get("camera_id", "unknown")
    camera["view"] = input(f"  view [{camera.get('view', 'unknown')}]: ").strip() or camera.get("view", "unknown")

    # Error tags
    print("\n  Error tags (optional):")
    error_tags = _prompt_tags([])

    # Notes
    notes = input("  Notes: ").strip()

    # Build final record
    record = {
        "schema_version": "1.0",
        "sample_id": candidate["sample_id"],
        "split": candidate["split"],
        "session_id": candidate["session_id"],
        "video_id": candidate["video_id"],
        "media_path": candidate["media_path"],
        "frame_index": candidate["frame_index"],
        "timestamp_ms": candidate["timestamp_ms"],
        "behavior": behavior,
        "ground_truth": ground_truth,
        "prediction": prediction,
        # This tool records ground truth, not model output. Saying so explicitly
        # keeps the evaluator from scoring the placeholder as a correct negative;
        # capture_predictions.py / offline_coco_adapter.py overwrite it.
        "prediction_status": "ran" if prediction else "not_run",
        "prediction_status_reason": "" if prediction else "annotation only; inference not run yet",
        "camera": camera,
        "near_duplicate_group": candidate["near_duplicate_group"],
        "error_tags": error_tags,
        "notes": notes,
        "provenance": candidate["provenance"],
        "review": {
            "status": review_status,
            "reviewer": reviewer,
            "reviewed_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        },
    }
    return record


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidates", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--reviewer", required=True, help="Reviewer identifier")
    parser.add_argument("--resume", action="store_true", help="Resume from existing output file")
    args = parser.parse_args()

    if not args.candidates.exists():
        raise SystemExit(f"Candidates file not found: {args.candidates}")

    candidates = _load_candidates(args.candidates)
    if not candidates:
        print("No candidates to review.")
        return 0

    # Load existing reviewed records if resuming
    reviewed: list[dict] = []
    reviewed_ids: set[str] = set()
    if args.resume and args.out.exists():
        for line in args.out.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                record = json.loads(line)
                reviewed.append(record)
                reviewed_ids.add(record["sample_id"])
            except json.JSONDecodeError:
                pass
        print(f"Resumed: {len(reviewed)} already reviewed")

    pending = [c for c in candidates if c["sample_id"] not in reviewed_ids]
    print(f"Total candidates: {len(candidates)} | Already reviewed: {len(reviewed)} | Pending: {len(pending)}")

    try:
        for i, candidate in enumerate(pending, 1):
            print(f"\n--- {i}/{len(pending)} ---")
            result = annotate_candidate(candidate, args.reviewer)
            if result == "quit":
                break
            if result:
                reviewed.append(result)
                _save_reviewed(args.out, reviewed)
                print(f"  Saved: {result['sample_id']} ({result['review']['status']})")
            else:
                print("  Skipped (no save)")
    except KeyboardInterrupt:
        print("\nInterrupted.")

    _save_reviewed(args.out, reviewed)
    print(f"\nDone. {len(reviewed)} total reviewed records written to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())