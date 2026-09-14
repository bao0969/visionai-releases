import json
import tempfile
import unittest
from pathlib import Path

from training.prepare_ut_interaction_temporal import parse_clip, prepare


class PrepareUtInteractionTemporalTests(unittest.TestCase):
    def test_parse_clip_maps_punch_and_push(self):
        punch = parse_clip(Path("utint_0_11_punch.mp4"))
        push = parse_clip(Path("utint_2_11_push.mp4"))
        self.assertEqual(punch["visionai_label"], "punching")
        self.assertEqual(push["visionai_label"], "hard-negatives")
        self.assertEqual(punch["group_id"], push["group_id"])
        self.assertIsNone(parse_clip(Path("uccrime_Fighting002_x264.mp4")))

    def test_prepare_keeps_groups_in_one_split_and_has_both_classes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "hitting"
            root.mkdir(parents=True)
            for group in range(1, 7):
                (root / f"utint_{group * 2}_{group}_punch.mp4").touch()
                (root / f"utint_{group * 2 + 1}_{group}_push.mp4").touch()
            metadata = Path(tmp) / "metadata.jsonl"
            split_root = Path(tmp) / "splits"
            result = prepare(root, metadata, split_root)
            self.assertEqual(result["records"], 12)
            manifest = json.loads((split_root / "split_manifest.json").read_text())
            self.assertEqual(manifest["teacher_used_as_ground_truth"], False)
            self.assertEqual(manifest["target_camera_validation"], False)
            for split in ("train", "val", "test"):
                samples = json.loads((split_root / split / "metadata.json").read_text())["samples"]
                self.assertEqual({s["visionai_label"] for s in samples}, {"punching", "hard-negatives"})
            group_splits = {}
            for split in ("train", "val", "test"):
                samples = json.loads((split_root / split / "metadata.json").read_text())["samples"]
                for sample in samples:
                    group_splits.setdefault(sample["group_id"], set()).add(split)
            self.assertTrue(all(len(splits) == 1 for splits in group_splits.values()))


if __name__ == "__main__":
    unittest.main()
