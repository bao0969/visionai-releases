import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from training.action_pose_bridge import build_action_clip
from training.mmaction_candidate import checkpoint_buffer, describe_scores, ensure_checkpoint, main, run_candidate


def profile_for(content=b"unit-test-checkpoint-not-real-weights"):
    return {"id": "fixture-not-a-trained-model", "runtime_profile": "unit-test",
            "labels": ["normal", "punching/slapping other person"], "checkpoint": {
                "filename": "fixture.pth", "url": "https://download.openmmlab.com/mmaction/fixture.pth",
                "sha256": hashlib.sha256(content).hexdigest()}}


def input_clip():
    return {"schema": "visionai.action_pose.v1", "sample_id": "test-fixture", "layout": "coco17",
            "coordinates": "pixel", "width": 640, "height": 480,
            "frames": [{"timestamp_ms": i * 40, "people": [{"track_id": "a",
                "landmarks": [[100 + j, 200 + j, 0.9] for j in range(17)]}]} for i in range(20)]}


class FixtureBackend:
    versions = {"runtime": "unit-test-only"}

    def __init__(self, *_args):
        pass

    def predict(self, clip):
        assert clip.keypoint.shape == (1, 20, 17, 2)
        return np.array([0.05, 0.95])


class MMActionCandidateTests(unittest.TestCase):
    def test_high_action_score_never_enables_alerts_or_becomes_ground_truth(self):
        result = run_candidate(build_action_clip(input_clip()), FixtureBackend(), profile_for(), 2)
        self.assertEqual(result["top_predictions"][0]["label"], "punching/slapping other person")
        self.assertFalse(result["alerts_enabled"])
        self.assertFalse(result["camera_accuracy_verified"])
        self.assertTrue(result["not_ground_truth"])
        self.assertTrue(result["review_required"])
        self.assertIsNone(result["production_behavior"])

    def test_malformed_model_vectors_are_rejected(self):
        for scores in ([0.2], [0.2, float("nan")], [2, -1], [0.1, 0.1], [[0.5, 0.5]]):
            with self.subTest(scores=scores), self.assertRaises(ValueError):
                describe_scores(scores, ["a", "b"])

    def test_checksum_failure_preserves_existing_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "fixture.pth"
            path.write_bytes(b"unrelated file")
            with self.assertRaisesRegex(ValueError, "checksum mismatch"):
                ensure_checkpoint(Path(tmp), profile_for(), download=True)
            self.assertEqual(path.read_bytes(), b"unrelated file")

    def test_missing_checkpoint_does_not_implicitly_download(self):
        with tempfile.TemporaryDirectory() as tmp, patch("training.mmaction_candidate.urlopen") as network:
            with self.assertRaisesRegex(ValueError, "checkpoint missing"):
                ensure_checkpoint(Path(tmp), profile_for())
            network.assert_not_called()

    def test_model_loader_uses_the_same_verified_bytes_after_cache_replacement(self):
        content = b"unit-test-checkpoint-not-real-weights"
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "checkpoint.pth"
            path.write_bytes(content)
            buffer = checkpoint_buffer(path, profile_for(content))
            path.write_bytes(b"replaced cache")
            self.assertEqual(buffer.read(), content)
            with self.assertRaisesRegex(ValueError, "immediately before model loading"):
                checkpoint_buffer(path, profile_for(content))

    def test_cli_executes_bridge_backend_and_writes_review_only_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "fixture.pth").write_bytes(b"unit-test-checkpoint-not-real-weights")
            source, out = root / "input.json", root / "report.json"
            source.write_text(json.dumps(input_clip()), encoding="utf-8")
            with patch("training.mmaction_candidate.load_profile", return_value=profile_for()):
                code = main(["--input", str(source), "--out", str(out), "--assets", str(root), "--top-k", "2"], FixtureBackend)
            self.assertEqual(code, 0)
            report = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(report["quality"]["sample_hz"], 25)
            self.assertFalse(report["alerts_enabled"])

    def test_sparse_pose_input_fails_before_runtime_or_download(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "input.json"
            payload = input_clip()
            for i, frame in enumerate(payload["frames"]):
                frame["timestamp_ms"] = i * 200
            source.write_text(json.dumps(payload), encoding="utf-8")
            with patch("training.mmaction_candidate.load_profile", return_value=profile_for()), \
                    patch("training.mmaction_candidate.ensure_checkpoint") as asset, \
                    patch("training.mmaction_candidate.MMActionSkeletonCandidate") as backend, \
                    self.assertRaises(SystemExit):
                main(["--input", str(source), "--out", str(root / "out.json"), "--download-assets"], backend)
            asset.assert_not_called()
            backend.assert_not_called()
            self.assertFalse((root / "out.json").exists())


if __name__ == "__main__":
    unittest.main()
