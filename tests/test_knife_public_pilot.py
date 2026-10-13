import unittest
import hashlib
import json
import tempfile
import subprocess
import sys
from pathlib import Path

from training.prepare_knife_public_pilot import (
    TRAIN_ANNOTATION_QUARANTINE, audit_records, balanced_rows, validate_labels,
)
from training.degrade_knife_public_pilot import crop_labels, safe_crop
from training.prepare_knife_evaluation_bundle import fill_ancestry_hashes, prepare as prepare_evaluation


def row(i, split="train", source="coco-2017", boxes=1):
    return {"sha256": f"hash{i}", "group": f"group{i}", "split": split, "source": source,
            "kind": "web", "boxes": boxes, "dhash": f"{i:016x}"}


class PublicKnifePilotTests(unittest.TestCase):
    def test_resume_refuses_completed_or_changed_run_without_overwriting_provenance(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            data, run = root / "data", root / "run"
            data.mkdir()
            (run / "fit/weights").mkdir(parents=True)
            (run / "fit/weights/last.pt").write_bytes(b"must never load this checkpoint")
            manifest = {"private_camera_images_used": 0, "synthetic_images_used": 0,
                        "classes": ["knife"], "protected_original_val_test_images": 1,
                        "summary": {}, "records": []}
            (data / "split_manifest.json").write_text(json.dumps(manifest))
            for status, digest, reason in (("TRAINED_NOT_PROMOTED", None, "already complete"),
                                           ("TRAINING", "changed", "recorded SHA-256")):
                with self.subTest(status=status):
                    previous = json.dumps({"status": status, "dataset_manifest_sha256": digest})
                    (run / "progress.json").write_text(previous)
                    result = subprocess.run([sys.executable, "-m", "training.train_public_knife_pilot",
                        "--dataset", str(data), "--out", str(run), "--resume"],
                        cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True, timeout=10)
                    self.assertEqual(result.returncode, 2)
                    self.assertIn(reason, result.stderr)
                    self.assertEqual((run / "progress.json").read_text(), previous)

    def test_ancestry_missing_hash_is_computed_only_from_verified_original_image(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            image = root / "image.png"
            Image.new("RGB", (16, 16), "red").save(image)
            record = {**row(1), "sha256": hashlib.sha256(image.read_bytes()).hexdigest(), "image": image.name}
            legacy = {key: value for key, value in record.items() if key != "dhash"}
            filled, count = fill_ancestry_hashes([legacy], [record], root, None)
            self.assertEqual(count, 1)
            self.assertEqual(len(filled[0]["dhash"]), 16)
            with self.assertRaisesRegex(ValueError, "recover original image"):
                fill_ancestry_hashes([legacy], [], root, None)
            image.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "original SHA-256"):
                fill_ancestry_hashes([legacy], [record], root, None)

    def test_changed_holdout_can_only_be_recovered_with_original_exact_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, trained, recovered = (root / name for name in ("source", "trained", "recovered"))
            for folder in (source, trained, recovered):
                folder.mkdir()
            holdout = {**row(3, "val", boxes=0), "image": "image.jpg", "label": "label.txt",
                       "sha256": hashlib.sha256(b"original").hexdigest(), "dhash": "ffffffffffffffff"}
            (source / "split_manifest.json").write_text(json.dumps({"records": [holdout]}))
            (trained / "split_manifest.json").write_text(json.dumps({"records": [row(0)]}))
            (source / "image.jpg").write_bytes(b"changed")
            (source / "label.txt").write_text("")
            (recovered / "image.jpg").write_bytes(b"also changed")
            with self.assertRaisesRegex(ValueError, "protected source image changed"):
                prepare_evaluation(source, trained, root / "rejected")
            with self.assertRaisesRegex(ValueError, "protected SHA-256"):
                prepare_evaluation(source, trained, root / "rejected-recovery", recovered)
            (recovered / "image.jpg").write_bytes(b"original")
            result = prepare_evaluation(source, trained, root / "accepted", recovered)
            self.assertEqual((root / "accepted" / "image.jpg").read_bytes(), b"original")
            self.assertEqual((source / "image.jpg").read_bytes(), b"changed")
            self.assertEqual(len(result["exact_hash_image_recoveries"]), 1)
            # A warm-start base that has seen the holdout must also be rejected.
            ancestor = root / "ancestor.json"
            ancestor.write_text(json.dumps({"records": [{**holdout, "split": "train"}]}))
            with self.assertRaisesRegex(ValueError, "leaks image hashes or groups"):
                prepare_evaluation(source, trained, root / "rejected-ancestor", recovered, ancestor)

    def test_sliver_crop_falls_back_without_teaching_visible_knives_as_background(self):
        labels = [[0.5, 0.5, 0.2, 0.4], [0.25, 0.5, 0.2, 0.2]]
        full = (0, 0, 1000, 500)
        crop = safe_crop(labels, 1000, 500, (340, 100, 400, 300))
        self.assertEqual(crop, full)
        self.assertEqual(crop_labels(labels, 1000, 500, crop), labels)

    def test_fully_excluded_knife_does_not_force_crop_fallback(self):
        crop = (300, 100, 400, 300)
        self.assertEqual(safe_crop([[0.05, 0.5, 0.1, 0.1]], 1000, 500, crop), crop)

    def test_known_fork_annotation_is_excluded_only_from_training(self):
        rows = [row(i, boxes=i % 2) for i in range(40)]
        bad = {**row(1000), "sha256": next(iter(TRAIN_ANNOTATION_QUARANTINE))}
        selected = balanced_rows(rows + [bad], "train", 32, [])
        self.assertNotIn(bad, selected)
        val = [{**r, "split": "val"} for r in rows + [bad]]
        self.assertIn({**bad, "split": "val"}, balanced_rows(val, "val", 32, []))

    def test_context_crop_maps_and_clips_all_visible_knives(self):
        boxes = crop_labels([[0.5, 0.5, 0.2, 0.4], [0.05, 0.5, 0.1, 0.1]],
                            1000, 500, (300, 100, 400, 300))
        self.assertEqual(len(boxes), 1)
        self.assertEqual(boxes[0], [0.5, 0.5, 0.5, 2 / 3])

    def test_negative_context_crop_keeps_empty_verified_labels(self):
        self.assertEqual(crop_labels([], 640, 480, (100, 100, 200, 200)), [])

    def test_source_group_or_hash_leak_is_rejected(self):
        original = row(1)
        for copied in ({**original, "split": "test"}, {**row(2, "val"), "group": original["group"]}):
            with self.subTest(copied=copied), self.assertRaises(ValueError):
                audit_records([original, copied])

    def test_private_and_synthetic_sources_never_enter_training(self):
        rows = [row(i, boxes=i % 2) for i in range(40)]
        rows += [row(100 + i, source="private-office") for i in range(20)]
        rows += [row(200 + i, source="simuletic-cctv-knife") for i in range(20)]
        selected = balanced_rows(rows, "train", 16, [])
        self.assertEqual(len(selected), 32)
        self.assertEqual({r["source"] for r in selected}, {"coco-2017"})

    def test_near_copy_of_unselected_original_test_image_is_excluded(self):
        rows = [row(i, boxes=i % 2) for i in range(40)]
        forbidden = row(1000)
        forbidden["dhash"] = "aaaaaaaaaaaaaaaa"
        rows.append(forbidden)
        protected = [{**row(1001, "test"), "dhash": "aaaaaaaaaaaaaaa8"}]
        selected = balanced_rows(rows, "train", 16, protected)
        self.assertNotIn(forbidden, selected)

    def test_missing_positive_labels_cannot_be_treated_as_background(self):
        with self.assertRaises(ValueError):
            validate_labels("", 1)
        validate_labels("", 0)
        validate_labels("0 0.5 0.5 0.1 0.2", 1)
        for label in ("1 0.5 0.5 0.1 0.2", "0 nan 0.5 0.1 0.2", "0 0 0.5 0.2 0.2"):
            with self.subTest(label=label), self.assertRaises(ValueError):
                validate_labels(label, 1)
