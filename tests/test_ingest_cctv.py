import json
import tempfile
import unittest
from pathlib import Path

from training.ingest_cctv import _probe_video, _sample_timestamps, _video_hash


class IngestCctvTests(unittest.TestCase):
    def test_sample_timestamps(self):
        stamps = _sample_timestamps(duration_sec=10.0, interval_sec=2.0, max_samples=100)
        self.assertEqual(stamps, [0.0, 2.0, 4.0, 6.0, 8.0])

    def test_sample_timestamps_max(self):
        stamps = _sample_timestamps(duration_sec=10.0, interval_sec=1.0, max_samples=3)
        self.assertEqual(len(stamps), 3)
        self.assertEqual(stamps, [0.0, 1.0, 2.0])

    def test_sample_timestamps_zero_interval_raises(self):
        with self.assertRaises(ValueError):
            _sample_timestamps(10.0, 0.0, 100)

    def test_video_hash_deterministic(self):
        with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as f:
            f.write(b"test video content")
            path = Path(f.name)
        try:
            h1 = _video_hash(path)
            h2 = _video_hash(path)
            self.assertEqual(h1, h2)
            self.assertEqual(len(h1), 16)
        finally:
            path.unlink()


class AssignSplitsTests(unittest.TestCase):
    def setUp(self):
        self.records = [
            {"sample_id": f"s{i}", "session_id": "sess-A", "video_id": f"v{i%3}", "near_duplicate_group": f"v{i%3}-grp", "split": "development"}
            for i in range(20)
        ]

    def test_session_policy_no_leakage(self):
        from training.assign_splits import _assign_splits_session, _validate_leakage
        ratios = {"development": 0.5, "validation": 0.25, "final_test": 0.25}
        assigned = _assign_splits_session(self.records, ratios, seed=42)
        _validate_leakage(assigned)  # should not raise

    def test_video_policy_no_leakage(self):
        from training.assign_splits import _assign_splits_video, _validate_leakage
        ratios = {"development": 0.5, "validation": 0.25, "final_test": 0.25}
        assigned = _assign_splits_video(self.records, ratios, seed=42)
        _validate_leakage(assigned, "video")  # should not raise

    def test_near_duplicate_policy_no_leakage(self):
        from training.assign_splits import _assign_splits_near_duplicate, _validate_leakage
        ratios = {"development": 0.5, "validation": 0.25, "final_test": 0.25}
        assigned = _assign_splits_near_duplicate(self.records, ratios, seed=42)
        _validate_leakage(assigned, "near_duplicate_group")

    def test_leakage_detection(self):
        from training.assign_splits import _validate_leakage
        # Same video in two splits
        bad = [
            {"sample_id": "a", "session_id": "s1", "video_id": "v1", "near_duplicate_group": "g1", "split": "development"},
            {"sample_id": "b", "session_id": "s1", "video_id": "v1", "near_duplicate_group": "g1", "split": "validation"},
        ]
        with self.assertRaises(ValueError) as cm:
            _validate_leakage(bad)
        self.assertIn("LEAKAGE", str(cm.exception))

    def test_leakage_detection_session(self):
        from training.assign_splits import _validate_leakage
        bad = [
            {"sample_id": "a", "session_id": "s1", "video_id": "v1", "near_duplicate_group": "g1", "split": "development"},
            {"sample_id": "b", "session_id": "s1", "video_id": "v2", "near_duplicate_group": "g2", "split": "validation"},
        ]
        with self.assertRaises(ValueError) as cm:
            _validate_leakage(bad)
        self.assertIn("session_id", str(cm.exception))


if __name__ == "__main__":
    unittest.main()