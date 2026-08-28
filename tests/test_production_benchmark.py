from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from training.production_benchmark_metrics import evaluate_events, load_golden_annotations


class ProductionBenchmarkMetricsTests(unittest.TestCase):
    def test_load_golden_rejects_unreviewed_annotations(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            annotations = Path(directory) / "annotations.jsonl"
            annotations.write_text(json.dumps({
                "video": "clip.mp4", "start": 0.0, "end": 2.0,
                "label": "normal", "person_id": "p1", "source": "camera-real",
                "reviewed": False,
            }) + "\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "reviewed=true"):
                load_golden_annotations(annotations)

    def test_evaluate_events_computes_confusion_and_false_alarms_per_hour(self) -> None:
        truth = [
            {"video": "negative.mp4", "start": 0.0, "end": 1800.0, "label": "normal", "person_id": "p1", "source": "camera-real", "reviewed": True},
            {"video": "fight.mp4", "start": 10.0, "end": 20.0, "label": "fighting", "person_id": "p2", "source": "camera-real", "reviewed": True},
        ]
        predicted = [
            {"video": "negative.mp4", "start": 100.0, "end": 101.0, "label": "fighting", "confidence": 0.8},
            {"video": "fight.mp4", "start": 11.0, "end": 19.0, "label": "fighting", "confidence": 0.9},
        ]
        result = evaluate_events(truth, predicted, {"negative.mp4": 1800.0, "fight.mp4": 30.0})
        self.assertEqual(result["status"], "BENCHMARKED")
        self.assertEqual(result["false_alarms"], 1)
        self.assertAlmostEqual(result["negative_hours"], 0.5)
        self.assertAlmostEqual(result["false_alarms_per_hour"], 2.0)
        self.assertEqual(result["per_class"]["fighting"]["tp"], 1)
        self.assertEqual(result["per_class"]["fighting"]["fp"], 1)
        self.assertEqual(result["per_class"]["fighting"]["fn"], 0)
        self.assertEqual(result["confusion_matrix"]["normal"]["fighting"], 1)
        self.assertEqual(result["confusion_matrix"]["fighting"]["fighting"], 1)

    def test_evaluate_events_refuses_empty_truth(self) -> None:
        self.assertEqual(evaluate_events([], [], {}), {
            "status": "INSUFFICIENT REAL DATA",
            "reason": "golden annotations are empty",
        })

    def test_load_golden_rejects_missing_video_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            annotations = Path(directory) / "annotations.jsonl"
            annotations.write_text(json.dumps({
                "video": "missing.mp4", "start": 0.0, "end": 2.0,
                "label": "normal", "person_id": "p1", "source": "camera-real",
                "reviewed": True,
            }) + "\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "video file does not exist"):
                load_golden_annotations(annotations, require_video_bytes=True)

    def test_load_golden_accepts_reviewed_real_video(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "clip.mp4").write_bytes(b"real nonempty bytes")
            annotations = root / "annotations.jsonl"
            annotations.write_text(json.dumps({
                "video": "clip.mp4", "start": 0.0, "end": 2.0,
                "label": "normal", "person_id": "p1", "source": "camera-real",
                "reviewed": True,
            }) + "\n", encoding="utf-8")
            records = load_golden_annotations(annotations, require_video_bytes=True)
            self.assertEqual(len(records), 1)
            self.assertEqual(records[0]["label"], "normal")

    def test_event_matching_uses_time_overlap_not_just_video_name(self) -> None:
        truth = [{"video": "v.mp4", "start": 20.0, "end": 25.0, "label": "fighting", "person_id": "p1", "source": "camera-real", "reviewed": True}]
        predicted = [{"video": "v.mp4", "start": 1.0, "end": 2.0, "label": "fighting", "confidence": 0.9}]
        result = evaluate_events(truth, predicted, {"v.mp4": 30.0})
        self.assertEqual(result["per_class"]["fighting"]["tp"], 0)
        self.assertEqual(result["per_class"]["fighting"]["fp"], 1)
        self.assertEqual(result["per_class"]["fighting"]["fn"], 1)
        self.assertEqual(result["confusion_matrix"]["fighting"]["normal"], 1)
        self.assertEqual(result["confusion_matrix"]["normal"]["fighting"], 1)


if __name__ == "__main__":
    unittest.main()
