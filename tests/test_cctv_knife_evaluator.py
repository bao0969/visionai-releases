import unittest
import json
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from training.evaluate_cctv_knife import evaluate_records, validate_manifest_record, load_manifest, main, run_model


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

    def test_invalid_truth_and_iou_cannot_produce_a_benchmark(self):
        base = {"id": "x", "media": "x.jpg", "reviewed": True,
                "objects": [], "metadata": {"distance": "near", "occlusion": "none", "lighting": "day"}}
        for obj in (None, {"label": "knife", "bbox": [0, 0, float("inf"), 10]},
                    {"label": "knife", "bbox": [False, 0, 10, 10]},
                    {"label": "knife", "bbox": [-1, 0, 10, 10]}):
            with self.subTest(obj=obj), self.assertRaises(ValueError):
                validate_manifest_record({**base, "objects": [obj]}, 1)
        for iou in (0, -1, float("nan"), float("inf"), 1.1):
            with self.subTest(iou=iou), self.assertRaises(ValueError):
                evaluate_records([], iou)

    def test_manifest_rejects_duplicate_frames_and_invalid_video_timestamps(self):
        base = {"id": "x", "media": "x.mp4", "timestamp_ms": 0, "reviewed": True,
                "objects": [], "metadata": {"distance": "near", "occlusion": "none", "lighting": "day"}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "manifest.jsonl"
            for ts in (None, -1, True, float("nan"), float("inf")):
                path.write_text(json.dumps({**base, "timestamp_ms": ts}), encoding="utf-8")
                with self.subTest(ts=ts), self.assertRaisesRegex(ValueError, "timestamp_ms"):
                    load_manifest(path, require_media=False)
            path.write_text(json.dumps(base) + "\n" + json.dumps(base), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "unique"):
                load_manifest(path, require_media=False)

    def test_cli_uses_manifest_threshold_and_marks_detector_scope(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = root / "frames.jsonl"
            manifest.write_text("", encoding="utf-8")
            model_manifest = root / "models.json"
            model_manifest.write_text(json.dumps({"knife": {"threshold": 0.2}}), encoding="utf-8")
            model = root / "knife.onnx"
            model.write_bytes(b"mock model")
            report = root / "report.json"
            hard = root / "new-directory" / "hard.jsonl"
            record = {"id": "negative", "truth": [], "predictions": [], "metadata": {}}
            with patch("training.evaluate_cctv_knife.load_manifest", return_value=[record]), \
                    patch("training.evaluate_cctv_knife.run_model", return_value=[record]) as infer:
                self.assertEqual(main(["--manifest", str(manifest), "--model", str(model),
                                       "--model-manifest", str(model_manifest), "--report", str(report),
                                       "--hard-negatives", str(hard)]), 0)
            self.assertEqual(infer.call_args.args[-1], 0.2)
            saved = json.loads(report.read_text(encoding="utf-8"))
            self.assertEqual(saved["confidence"], 0.2)
            self.assertFalse(saved["alerts_enabled"])
            self.assertFalse(saved["camera_alert_accuracy_verified"])
            self.assertEqual(saved["prediction_scope"], "full_frame_detector_only")
            self.assertTrue(hard.exists())

    def test_inference_uses_model_size_production_padding_nms_and_native_coordinates(self):
        import numpy as np

        # 1600x800 media becomes 960x480 before the fixed 512px model input.
        # A score .30 must survive the shipped .20, even though the old .45 lost it.
        output = np.array([[[256, 256], [256, 256], [256, 128], [128, 64], [.30, .25]]], dtype=np.float32)
        session = SimpleNamespace(
            get_inputs=lambda: [SimpleNamespace(name="images", shape=[1, 3, 512, 512])],
            get_outputs=lambda: [SimpleNamespace(shape=[1, 5, 2])],
        )
        tensors = []

        def infer(_outputs, inputs):
            tensors.append(inputs["images"])
            return [output]

        session.run = infer
        record = {"id": "positive", "media": "x.jpg", "objects": [{"bbox": [400, 200, 1200, 600]}],
                  "metadata": {}}
        frame = np.zeros((800, 1600, 3), dtype=np.uint8)
        frame[:, :, 2] = 255
        with patch("onnxruntime.InferenceSession", return_value=session), \
                patch("training.evaluate_cctv_knife._load_frame", return_value=frame):
            result = run_model([record], Path("frames.jsonl"), Path("model.onnx"), .20)
        self.assertEqual(tensors[0].shape, (1, 3, 512, 512))
        np.testing.assert_allclose(tensors[0][0, :, 0, 0], 0x72 / 255)
        np.testing.assert_allclose(tensors[0][0, :, 256, 256], [1, 0, 0])
        self.assertEqual(len(result[0]["predictions"]), 1, "nested duplicate uses production IoS NMS")
        np.testing.assert_allclose(result[0]["predictions"][0][:4], [400, 200, 1200, 600])
        self.assertEqual(evaluate_records(result)["tp"], 1)


if __name__ == "__main__":
    unittest.main()
