import copy
import tempfile
import unittest
from pathlib import Path

from training.knife_prediction_evidence import compare_evidence, digest, load_evidence, score_evidence, validate, write_evidence


def fixture():
    return {"schema": "knife-prediction-evidence-v1", "plan_sha256": "a" * 64, "manifest_sha256": "b" * 64,
            "model_sha256": "c" * 64, "class_index": 0, "num_classes": 1, "score_floor": 0.1, "record_count": 2,
            "records": [{"image_id": "positive", "group": "video-a", "image_sha256": "d" * 64, "label_sha256": "e" * 64,
                         "width": 100, "height": 100, "truth": [[10, 10, 30, 30]],
                         "predictions": [{"box": [10, 10, 30, 30], "score": 0.8}, {"box": [12, 12, 29, 29], "score": 0.7}]},
                        {"image_id": "negative", "group": "video-b", "image_sha256": "f" * 64, "label_sha256": "0" * 64,
                         "width": 100, "height": 100, "truth": [], "predictions": []}]}


class PredictionEvidenceTests(unittest.TestCase):
    def test_one_to_one_matching_counts_duplicates_as_false_boxes(self):
        score = score_evidence(fixture(), 0.35)
        self.assertEqual((score["found"], score["false_images"], score["tp"], score["fp"], score["fn"]), (1, 0, 1, 1, 0))

    def test_false_image_is_per_negative_not_per_box(self):
        evidence = fixture()
        evidence["records"][1]["predictions"] = copy.deepcopy(evidence["records"][0]["predictions"])
        score = score_evidence(evidence, 0.35)
        self.assertEqual((score["false_images"], score["fp"]), (1, 3))

    def test_missing_predictions_and_duplicate_ids_never_become_negatives(self):
        for mutation in (lambda e: e["records"][1].pop("predictions"),
                         lambda e: e["records"][1].update(image_id="positive"),
                         lambda e: e.update(record_count=1)):
            with self.subTest(mutation=mutation):
                evidence = fixture()
                mutation(evidence)
                with self.assertRaises(ValueError):
                    validate(evidence)

    def test_same_image_bytes_under_two_ids_are_rejected(self):
        for group in ("video-a", "video-b"):
            evidence = fixture()
            duplicate = copy.deepcopy(evidence["records"][0])
            duplicate.update(image_id="duplicate", group=group)
            evidence["records"].append(duplicate)
            evidence["record_count"] += 1
            with self.subTest(group=group):
                with self.assertRaisesRegex(ValueError, "duplicate image SHA-256"):
                    score_evidence(evidence, 0.35)
                with tempfile.TemporaryDirectory() as folder:
                    path = Path(folder) / "evidence.json"
                    with self.assertRaisesRegex(ValueError, "duplicate image SHA-256"):
                        write_evidence(path, evidence)
                    self.assertFalse(path.exists())

    def test_nonfinite_or_invalid_boxes_and_scores_fail(self):
        for change in ({"score": float("nan")}, {"score": 1.1}, {"score": 0.09},
                       {"box": [10, 10, 5, 20]}, {"box": [200, 200, 210, 210]}, {"score": True}):
            evidence = fixture()
            evidence["records"][0]["predictions"][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                validate(evidence)

    def test_out_of_range_integer_fails_validation(self):
        evidence = fixture()
        evidence["records"][0]["width"] = 10**400
        with self.assertRaises(ValueError):
            validate(evidence)

    def test_saved_floor_cannot_be_undercut(self):
        with self.assertRaises(ValueError):
            score_evidence(fixture(), 0.05)

    def test_file_hash_model_and_plan_are_mandatory_and_checked(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "evidence.json"
            evidence = fixture()
            checksum = write_evidence(path, evidence)
            kwargs = dict(expected_sha256=checksum, plan_sha256="a" * 64, model_sha256="c" * 64, manifest_sha256="b" * 64)
            self.assertEqual(load_evidence(path, **kwargs), evidence)
            with self.assertRaises(FileExistsError):
                write_evidence(path, evidence)
            for key in kwargs:
                wrong = {**kwargs, key: "9" * 64}
                with self.subTest(key=key), self.assertRaises(ValueError):
                    load_evidence(path, **wrong)
            path.write_bytes(path.read_bytes() + b" ")
            with self.assertRaises(ValueError):
                load_evidence(path, **kwargs)
            self.assertNotEqual(digest(path.read_bytes()), checksum)

    def test_duplicate_json_key_is_rejected_even_with_matching_file_hash(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "evidence.json"
            write_evidence(path, fixture())
            data = path.read_bytes().replace(b'"truth":[[', b'"truth":[],"truth":[[', 1)
            path.write_bytes(data)
            with self.assertRaisesRegex(ValueError, "duplicate evidence field: truth"):
                load_evidence(path, expected_sha256=digest(data), plan_sha256="a" * 64,
                              model_sha256="c" * 64, manifest_sha256="b" * 64)

    def test_comparison_refuses_changed_labels_groups_images_or_coordinates(self):
        for field, value in (("truth", []), ("image_sha256", "1" * 64), ("label_sha256", "2" * 64),
                             ("group", "other-source"), ("width", 200), ("image_id", "other-image")):
            baseline, candidate = fixture(), fixture()
            candidate["records"][0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                compare_evidence(baseline, candidate, 0.35)

    def test_comparison_accepts_reordering_but_cannot_qualify_promotion(self):
        baseline, candidate = fixture(), fixture()
        candidate["model_sha256"] = "9" * 64
        candidate["records"].reverse()
        report = compare_evidence(baseline, candidate, 0.35)
        self.assertFalse(report["promotion_qualified"])
        self.assertEqual(report["baseline"]["found"], report["candidate"]["found"])


if __name__ == "__main__":
    unittest.main()
