from __future__ import annotations

import tempfile
import unittest
from collections import Counter
from pathlib import Path
from unittest.mock import patch

from training.ingest_caucafall import ACTIVITY_TO_VISIONAI as CAUCA_LABELS, build_records, frame_labels
from training.ingest_meva import ACTIVITY_TO_VISIONAI as MEVA_LABELS, clip_window, crop_box, read_activities, time_window_groups
from training.public_action_splits import SPLITS, assign_group_splits, split_summary


class GroupSplitTests(unittest.TestCase):
    def test_every_group_lands_in_one_split_and_every_split_gets_each_label(self):
        groups = {f"g{i}": Counter({"a": 10 + i, "b": 3 + i % 4}) for i in range(12)}
        assignment = assign_group_splits(groups, "seed")
        self.assertEqual(set(assignment), set(groups))
        records = [{"split": assignment[g], "split_group": g, "visionai_label": label}
                   for g, counts in groups.items() for label, n in counts.items() for _ in range(n)]
        summary = split_summary(records)
        self.assertEqual(summary["leakage_check"], "PASSED")
        for name in SPLITS:
            self.assertEqual(set(summary["per_split_label"][name]), {"a", "b"})

    def test_ten_equal_subjects_split_six_two_two(self):
        groups = {f"subject-{i}": Counter({"fall": 5, "walk": 1}) for i in range(1, 11)}
        assignment = assign_group_splits(groups, "seed", (0.6, 0.2, 0.2))
        self.assertEqual(Counter(assignment.values()), Counter({"train": 6, "val": 2, "test": 2}))

    def test_summary_flags_a_group_in_two_splits(self):
        records = [{"split": "train", "split_group": "g", "visionai_label": "a"},
                   {"split": "test", "split_group": "g", "visionai_label": "a"}]
        self.assertEqual(split_summary(records)["leakage_check"], "FAILED")


class MevaTests(unittest.TestCase):
    def test_same_hour_and_overlapping_clips_share_a_group(self):
        groups = time_window_groups([
            "2018-03-07.17-00-00.17-05-00.bus.G331",
            "2018-03-07.17-25-00.17-30-00.school.G421",  # same hour, other site
            "2018-03-07.16-58-00.17-03-00.bus.G508",     # starts 16h but overlaps 17-00
            "2018-03-07.11-00-00.11-05-00.bus.G331",
            "2018-03-09.17-00-00.17-05-00.bus.G331",     # same time, other date
        ])
        evening = {groups["2018-03-07.17-00-00.17-05-00.bus.G331"]}
        self.assertEqual({groups["2018-03-07.17-25-00.17-30-00.school.G421"],
                          groups["2018-03-07.16-58-00.17-03-00.bus.G508"]}, evening)
        self.assertNotIn(groups["2018-03-07.11-00-00.11-05-00.bus.G331"], evening)
        self.assertNotIn(groups["2018-03-09.17-00-00.17-05-00.bus.G331"], evening)

    def test_reads_only_mapped_activities(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "x.activities.yml"
            path.write_text(
                "- { meta: x }\n"
                "- {'act': {'act2': {'person_sits_down': 1.0}, 'actors': [{'id1': 19, 'timespan': [{'tsr0': [866, 903]}]}], 'id2': 12, 'src_status': 'good', 'timespan': [{'tsr0': [866, 903]}]}}\n"
                "- {'act': {'act2': {'vehicle_turns_left': 1.0}, 'actors': [{'id1': 3, 'timespan': [{'tsr0': [1, 9]}]}], 'id2': 13, 'src_status': 'good', 'timespan': [{'tsr0': [1, 9]}]}}\n",
                encoding="utf-8")
            acts = read_activities(path)
        self.assertEqual(acts, [{"activity": "person_sits_down", "id": 12, "status": "good",
                                 "actors": [19], "start": 866, "end": 903}])

    def test_window_pads_one_second_and_caps_at_ten(self):
        self.assertEqual(clip_window(100, 130, 30.0, 9000), (70, 160))
        first, last = clip_window(0, 5000, 30.0, 9000)
        self.assertEqual(last - first + 1, 300)
        self.assertEqual(clip_window(5, 8990, 30.0, 9000)[1] - clip_window(5, 8990, 30.0, 9000)[0] + 1, 300)

    def test_crop_is_even_inside_frame_and_covers_actor(self):
        x, y, w, h = crop_box([(1850, 1000, 1900, 1075)], 1920, 1080)
        self.assertTrue(w % 2 == 0 and h % 2 == 0 and x % 2 == 0 and y % 2 == 0)
        self.assertTrue(0 <= x and x + w <= 1920 and 0 <= y and y + h <= 1080)
        self.assertTrue(x <= 1850 and y <= 1000)

    def test_every_mapped_label_is_a_behavior_dataset_folder(self):
        root = Path(__file__).resolve().parents[1] / "behavior-dataset"
        for label in set(MEVA_LABELS.values()) | set(CAUCA_LABELS.values()):
            self.assertTrue((root / label).is_dir(), label)


class CaucaTests(unittest.TestCase):
    def test_ingest_preserves_fall_annotation_time_in_seconds(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / "files/CAUCAFall/Subject.1/Fall sitting"
            folder.mkdir(parents=True)
            (folder / "clip.avi").touch()
            for i, value in enumerate([0, 0, 1, 1]):
                (folder / f"frame-{i:05d}.txt").write_text(f"{value} 0.5 0.5 0.2 0.4\n", encoding="utf-8")
            with patch("training.ingest_caucafall.video_fps", return_value=23.0):
                record = build_records(root, Path("behavior-dataset"))[0]
            self.assertEqual(record["first_fall_frame"], 2)
            self.assertAlmostEqual(record["first_fall_s"], 2 / 23)
            self.assertEqual(record["fps"], 23.0)

    def test_frame_labels_skip_the_legend_and_keep_frame_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "classes.txt").write_text("nofall\nfall\n", encoding="utf-8")
            for i, value in enumerate([0, 0, 1, 1], start=1):
                (folder / f"cfs1-{i:05d}.txt").write_text(f"{value} 0.5 0.5 0.2 0.4\n", encoding="utf-8")
            self.assertEqual(frame_labels(folder), [0, 0, 1, 1])

    def test_falls_are_not_mixed_with_deliberate_lowering(self):
        self.assertEqual(CAUCA_LABELS["Kneel"], "hard-negatives")
        self.assertEqual({v for k, v in CAUCA_LABELS.items() if k.startswith("Fall")}, {"falling"})


if __name__ == "__main__":
    unittest.main()
