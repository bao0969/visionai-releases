import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from training import evaluate_knife_candidates as parity
from training import evaluate_knife_sliced as evaluator
from training import knife_sliced_inference as sliced
from training.evaluate_knife_ensemble import digest
from training.prepare_knife_fresh_coco_test import prepare
from training.prepare_knife_v2_dataset import difference_hash


class KnifeSlicedTests(unittest.TestCase):
    def test_crops_cover_odd_sized_frame_and_translate_boxes_to_frame_coordinates(self):
        regions = sliced.tile_regions(101, 79)
        covered = np.zeros((79, 101), dtype=bool)
        for x1, y1, x2, y2 in regions:
            covered[y1:y2, x1:x2] = True
        self.assertTrue(covered.all())
        self.assertEqual(len(regions), 4)
        frame = np.zeros((79, 101, 3), dtype=np.uint8)
        with patch.object(parity, "run_model", return_value=[([5, 7, 15, 17], 0.9)]), \
                patch.object(parity, "model_input_size", return_value=640):
            boxes = sliced.tile_predictions(object(), frame)
        self.assertEqual({tuple(b) for b, _ in boxes},
                         {(5 + x, 7 + y, 15 + x, 17 + y) for x, y, _, _ in regions})

    def test_false_box_on_positive_image_is_not_counted_as_found(self):
        sample = {"kind": "web", "truth": [[10, 10, 20, 20]], "areas": [0.01], "negative_objects": [],
                  "baseline_predictions": [([70, 70, 90, 90], 0.9)],
                  "auxiliary_predictions": [], "tile_predictions": []}
        self.assertEqual(sliced.score([sample], None)["knife_images_found"]["found"], 0)
        self.assertEqual(sliced.score([sample], None)["boxes"]["fp"], 1)

    def test_high_tile_score_cannot_remove_full_frame_evidence(self):
        sample = {"baseline_predictions": [([10, 10, 20, 20], 0.21)],
                  "auxiliary_predictions": [([30, 30, 50, 50], 0.3)],
                  "tile_predictions": [([10, 10, 20, 20], 0.99), ([60, 60, 70, 70], 0.8)]}
        self.assertEqual(sliced.combine(sample, 0.5), sample["baseline_predictions"] +
                         sample["auxiliary_predictions"] + [sample["tile_predictions"][1]])

    def test_val_budget_is_count_based_and_does_not_round_away_one_extra_alarm(self):
        negative = {"kind": "web", "truth": [], "areas": [], "negative_objects": [],
                    "baseline_predictions": [], "auxiliary_predictions": [], "tile_predictions": []}
        samples = [copy.deepcopy(negative) for _ in range(100)]
        samples[0]["tile_predictions"] = [([0, 0, 10, 10], 0.30)]
        samples[1]["tile_predictions"] = [([0, 0, 10, 10], 0.25)]
        samples += [{**copy.deepcopy(negative), "truth": [[0, 0, 10, 10]], "areas": [0.1],
                     "tile_predictions": [([0, 0, 10, 10], 0.30)]}]
        threshold, _, _ = sliced.select_on_val(samples)
        self.assertEqual(threshold, 0.3)
        self.assertEqual(sliced.score(samples, threshold)["negative_images_with_false_knife"]["count"], 1)

    def test_test_requires_exact_protected_records_not_only_claimed_manifest_hash(self):
        rows = [{"sha256": "original", "group": "g", "dhash": "0123456789abcdef"}]
        models = {"baseline": "base", "coco": "coco"}
        lock = {"split": "val", "eligible_for_new_public_test": True,
                "protected_records_sha256": evaluator.digest_rows(rows),
                "key": {"models": models, "sliced_sha256": digest(Path(sliced.__file__)),
                        "evaluator_sha256": digest(Path(evaluator.__file__)),
                        "parity_sha256": digest(Path(parity.__file__)), "dataset_manifest_sha256": "dev"}}
        fresh = {"protected_records": rows, "development_manifest_sha256": "dev", "protected_manifest_sha256": "dev"}
        evaluator.validate_test_lock(fresh, lock, models)
        altered = {**fresh, "protected_records": [{**rows[0], "sha256": "removed-original"}]}
        with self.assertRaisesRegex(ValueError, "protected prior sample list changed"):
            evaluator.validate_test_lock(altered, lock, models)
        with self.assertRaisesRegex(ValueError, "NEW test"):
            evaluator.validate_test_lock({"records": []}, lock, models)

    def test_changed_label_fails_before_prediction_cache_reuse(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "image.jpg").write_bytes(b"file hash sufficient before decode")
            (root / "label.txt").write_text("0 .5 .5 .2 .2\n")
            (root / "split_manifest.json").write_text(json.dumps({"records": [{"split": "val", "image": "image.jpg",
                "label": "label.txt", "sha256": digest(root / "image.jpg"), "boxes": 0}]}))
            with self.assertRaisesRegex(ValueError, "label count"):
                evaluator.fingerprint(root, "val")

    def test_fresh_builder_excludes_original_parent_of_a_training_crop(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            images, development = root / "source", root / "development"
            images.mkdir()
            development.mkdir()
            rng = np.random.default_rng(54)
            metadata, annotations = [], []
            for index in range(125):
                file_name = f"{index:012}.jpg"
                Image.fromarray(rng.integers(0, 255, (32, 32, 3), dtype=np.uint8)).save(images / file_name)
                metadata.append({"id": index, "file_name": file_name, "width": 32, "height": 32, "license": 1})
                annotations.append({"image_id": index, "category_id": 49 if index < 25 else 77,
                                    "bbox": [2, 2, 10, 10], "iscrowd": 0})
            # The trained crop has unrelated bytes/dHash. Its ORIGINAL parent must
            # still be protected, even when the crop itself cannot match that photo.
            parent = images / "000000000000.jpg"
            prior = [{"sha256": "crop-bytes", "dhash": "0000000000000000", "group": "crop-family",
                      "parent_sha256": digest(parent), "parent_dhash": difference_hash(parent), "split": "train"}]
            (development / "split_manifest.json").write_text(json.dumps({"records": prior}))
            annotation_file = root / "instances.json"
            annotation_file.write_text(json.dumps({"images": metadata, "annotations": annotations,
                "categories": [{"id": 49, "name": "knife"}], "licenses": [{"id": 1, "name": "fixture"}]}))
            result = prepare(annotation_file, images, development, root / "output", max_negatives=100)
            self.assertEqual(result["positives"], 24)
            self.assertEqual(result["negatives"], 100)
            manifest = json.loads((root / "output/split_manifest.json").read_text())
            self.assertNotIn(0, {r["coco_image_id"] for r in manifest["records"]})
            self.assertFalse(manifest["selection_uses_predictions"])


if __name__ == "__main__":
    unittest.main()
