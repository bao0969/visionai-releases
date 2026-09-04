import unittest

from training.evaluate_cctv_knife import evaluate_records, validate_manifest_record


class CctvKnifeEvaluatorTests(unittest.TestCase):
    def test_counts_tp_fp_fn_with_one_to_one_iou_matching(self):
        records = [
            {
                "id": "positive",
                "truth": [[0, 0, 100, 100]],
                "predictions": [[0, 0, 100, 100, 0.9], [200, 200, 240, 240, 0.8]],
                "metadata": {"distance": "near", "occlusion": "none", "lighting": "day"},
            },
            {
                "id": "missed",
                "truth": [[10, 10, 60, 60]],
                "predictions": [],
                "metadata": {"distance": "far", "occlusion": "partial", "lighting": "low"},
            },
        ]
        result = evaluate_records(records, iou_threshold=0.5)
        self.assertEqual((result["tp"], result["fp"], result["fn"]), (1, 1, 1))
        self.assertAlmostEqual(result["precision"], 0.5)
        self.assertAlmostEqual(result["recall"], 0.5)
        self.assertAlmostEqual(result["f1"], 0.5)

    def test_reports_metadata_breakdowns_and_hard_negative_false_positives(self):
        records = [
            {
                "id": "hard-negative",
                "truth": [],
                "predictions": [[0, 0, 10, 10, 0.7]],
                "metadata": {"distance": "unknown", "occlusion": "none", "lighting": "low", "hard_negative": True},
            },
            {
                "id": "positive",
                "truth": [[0, 0, 10, 10]],
                "predictions": [[0, 0, 10, 10, 0.8]],
                "metadata": {"distance": "near", "occlusion": "none", "lighting": "day"},
            },
        ]
        result = evaluate_records(records)
        self.assertEqual(result["breakdowns"]["lighting"]["low"]["fp"], 1)
        self.assertEqual(result["breakdowns"]["lighting"]["day"]["tp"], 1)
        self.assertEqual(result["hard_negative_false_positives"], ["hard-negative"])

    def test_manifest_requires_human_review_and_real_ground_truth_boxes(self):
        base = {
            "id": "frame-1",
            "media": "clips/example.mp4",
            "timestamp_ms": 1000,
            "reviewed": True,
            "objects": [{"label": "knife", "bbox": [0, 0, 100, 100]}],
            "metadata": {"distance": "near", "occlusion": "none", "lighting": "day"},
        }
        validate_manifest_record(base, 1)
        with self.assertRaisesRegex(ValueError, "reviewed=true"):
            validate_manifest_record({**base, "reviewed": False}, 1)
        with self.assertRaisesRegex(ValueError, "bbox"):
            validate_manifest_record({**base, "objects": [{"label": "knife"}]}, 1)

    def test_empty_evaluation_is_data_gap_not_fake_zero_metric(self):
        result = evaluate_records([])
        self.assertEqual(result["status"], "DATA_GAP")
        self.assertNotIn("precision", result)


if __name__ == "__main__":
    unittest.main()
