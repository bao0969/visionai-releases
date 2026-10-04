"""knife-v2 dataset split and evaluation helpers.

The property that matters most: frames of one recording never end up on both
sides of the train/test line. The publisher's own split does exactly that
(ABbframe00154 in train, ABbframe00010 in test), so these tests pin the grouping
rules and the split assignment rather than any particular count.
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from training.evaluate_knife_candidates import (
    choose_threshold, decode, letterbox_geometry, match, production_nms, score_samples,
)
from training.export_knife_onnx import expected_points
from training.prepare_knife_v2_dataset import (
    assign_group_splits, check_no_group_leak, drop_redundant_copies, merge_near_duplicate_groups,
    sohas_group, sohas_label_lines, voc_to_yolo,
)


class GroupingTests(unittest.TestCase):
    def test_lab_sequence_frames_share_one_group(self):
        self.assertEqual(sohas_group("ABbframe00154.jpg"), sohas_group("ABbframe00010.jpg"))
        self.assertEqual(sohas_group("ABbframe00154.jpg")[0], "lab")
        self.assertNotEqual(sohas_group("ABbframe00154.jpg")[2], sohas_group("HBmframe00151.jpg")[2])
        # same camera position, different run: kept together so test sees an unseen position
        self.assertEqual(sohas_group("ABbframe00154.jpg")[2], sohas_group("ABsframe00010.jpg")[2])

    def test_zone_video_groups_across_object_types(self):
        # the same recording, z3v7, filmed with a pistol and with a phone
        self.assertEqual(sohas_group("pistola_z3v7_01.jpg")[2], sohas_group("smartphone_z3v7_03.jpg")[2])

    def test_web_video_family_is_one_group(self):
        self.assertEqual(sohas_group("KravMagaTraining019.jpg")[2], sohas_group("KravMagaTraining245.jpg")[2])
        self.assertEqual(sohas_group("KravMagaTraining019.jpg")[0], "web")

    def test_numbered_frames_are_blocked(self):
        self.assertEqual(sohas_group("knife_1000.jpg")[2], sohas_group("knife_1099.jpg")[2])
        self.assertNotEqual(sohas_group("knife_1000.jpg")[2], sohas_group("knife_1100.jpg")[2])

    def test_dsc_and_img_are_lab(self):
        self.assertEqual(sohas_group("DSC_00021.jpg")[0], "lab")
        self.assertEqual(sohas_group("img1102.jpg")[0], "lab")
        self.assertEqual(sohas_group("img498v.jpg")[0], "lab")


class LabelTests(unittest.TestCase):
    def test_only_knife_becomes_a_box(self):
        knives, others = sohas_label_lines("2 0.5 0.5 0.1 0.2\n1 0.3 0.3 0.05 0.05\n")
        self.assertEqual(knives, ["0 0.5 0.5 0.1 0.2"])
        self.assertEqual(others, ["smartphone"])

    def test_handled_object_without_knife_is_a_negative(self):
        knives, others = sohas_label_lines("3 0.5 0.5 0.1 0.2\n")
        self.assertEqual(knives, [])
        self.assertEqual(others, ["purse"])

    def test_voc_knife_box(self):
        xml = ("<annotation><size><width>200</width><height>100</height></size>"
               "<object><name>knife</name><bndbox><xmin>20</xmin><ymin>10</ymin><xmax>60</xmax><ymax>30</ymax></bndbox></object>"
               "<object><name>person</name><bndbox><xmin>0</xmin><ymin>0</ymin><xmax>10</xmax><ymax>10</ymax></bndbox></object>"
               "</annotation>")
        self.assertEqual(voc_to_yolo(xml), ["0 0.200000 0.200000 0.200000 0.200000"])


def _record(name, kind="web", group=None, dhash=None, source="od-weapon-sohas"):
    return {"source_name": name, "kind": kind, "group": group or sohas_group(name)[2], "dhash": dhash, "source": source}


class SplitTests(unittest.TestCase):
    def test_no_group_in_two_splits(self):
        records = [_record(f"ABbframe{i:05d}.jpg", "lab") for i in range(30)]
        records += [_record(f"HBmframe{i:05d}.jpg", "lab") for i in range(30)]
        records += [_record(f"knife_{i}.jpg") for i in range(2000)]
        records += [_record(f"KravMagaTraining{i}.jpg") for i in range(200)]
        assign_group_splits(records)
        self.assertEqual(check_no_group_leak(records), [])
        self.assertEqual({r["split"] for r in records if r["kind"] == "web"}, {"train", "val", "test"})

    def test_forced_lab_to_test(self):
        records = [_record(f"ABbframe{i:05d}.jpg", "lab") for i in range(10)] + [_record(f"knife_{i}.jpg") for i in range(500)]
        assign_group_splits(records, forced={"lab": "test"})
        self.assertEqual({r["split"] for r in records if r["kind"] == "lab"}, {"test"})

    def test_assignment_is_deterministic(self):
        def build():
            records = [_record(f"knife_{i}.jpg") for i in range(1500)]
            assign_group_splits(records)
            return [r["split"] for r in records]
        self.assertEqual(build(), build())

    def test_preassigned_split_is_kept(self):
        records = [_record("knife_1.jpg"), {**_record("oi-1", "open_images", "oi:1"), "split": "test"}]
        assign_group_splits(records)
        self.assertEqual(records[1]["split"], "test")

    def test_near_duplicates_merge_groups(self):
        records = [_record("knife_5.jpg", dhash="ffff0000ffff0000"), _record("KravMagaTraining1.jpg", dhash="ffff0000ffff0001"),
                   _record("pistol_900.jpg", dhash="0123456789abcdef")]
        merges = merge_near_duplicate_groups(records)
        self.assertEqual(merges, 1)
        self.assertEqual(records[0]["group"], records[1]["group"])
        self.assertNotEqual(records[0]["group"], records[2]["group"])
        assign_group_splits(records)
        self.assertEqual(records[0]["split"], records[1]["split"])

    def test_similar_but_different_frames_do_not_chain(self):
        # 4 bits apart: two recordings in front of the same plain wall, not copies
        records = [_record("ABbframe00001.jpg", "lab", dhash="ffff0000ffff0000"),
                   _record("knife_5.jpg", dhash="ffff0000ffff000f")]
        self.assertEqual(merge_near_duplicate_groups(records), 0)
        self.assertNotEqual(records[0]["group"], records[1]["group"])

    def test_mixed_kind_group_is_assigned_once_by_majority(self):
        records = [{**_record(f"ABbframe{i:05d}.jpg", "lab"), "group": "g1"} for i in range(3)]
        records.append({**_record("knife_1.jpg"), "group": "g1"})
        records += [_record(f"HBmframe{i:05d}.jpg", "lab") for i in range(40)]
        assign_group_splits(records)
        self.assertEqual(len({r["split"] for r in records if r["group"] == "g1"}), 1)
        self.assertEqual(check_no_group_leak(records), [])

    def test_knife_detection_copies_are_dropped(self):
        records = [_record("knife_5.jpg", dhash="ffff0000ffff0000"),
                   _record("knife_5.jpg", dhash="ffff0000ffff0001", source="od-weapon-knife-detection"),
                   _record("DSC_0001.jpg", "lab", dhash="0f0f0f0f0f0f0f0f", source="od-weapon-knife-detection")]
        kept = drop_redundant_copies(records)
        self.assertEqual([r["source_name"] for r in kept], ["knife_5.jpg", "DSC_0001.jpg"])


class EvaluationTests(unittest.TestCase):
    def test_letterbox_matches_vision_base(self):
        # 960x540 into 512: scale 0.5333, draw 512x288, pad (0, 112)
        scale, draw_w, draw_h, pad_x, pad_y = letterbox_geometry(512, 960, 540)
        self.assertEqual((draw_w, draw_h, pad_x, pad_y), (512, 288, 0, 112))
        self.assertAlmostEqual(scale, 512 / 960)

    def test_expected_points_for_512(self):
        self.assertEqual(expected_points(512), 5376)  # knife-v1's [1, 5, 5376]

    def test_decode_maps_back_and_floors(self):
        import numpy as np
        output = np.zeros((1, 5, 3), dtype=np.float32)
        output[0, :, 0] = [256, 256, 64, 32, 0.9]   # kept
        output[0, :, 1] = [100, 200, 10, 10, 0.05]  # under floor
        output[0, :, 2] = [258, 256, 60, 30, 0.6]   # suppressed by the first (IoS)
        boxes = decode(output, 0.5, 0, 112, 960, 540)
        self.assertEqual(len(boxes), 1)
        box, score = boxes[0]
        self.assertAlmostEqual(score, 0.9, places=5)
        self.assertEqual([round(v) for v in box], [448, 256, 576, 320])

    def test_production_nms_uses_overlap_of_smaller(self):
        big = ([0, 0, 100, 100], 0.9)
        inside = ([10, 10, 30, 30], 0.8)  # IoU 0.04 but fully inside: production drops it
        self.assertEqual(production_nms([big, inside]), [big])

    def test_match_and_scores(self):
        truth = [[0, 0, 10, 10]]
        matched, fp = match(truth, [([0, 0, 10, 10], 0.9), ([50, 50, 60, 60], 0.8)], 0.5, 0.5)
        self.assertEqual((matched, fp), ([True], 1))
        samples = [
            {"kind": "lab", "negative_objects": [], "truth": truth, "areas": [0.001], "predictions": [([0, 0, 10, 10], 0.6)]},
            {"kind": "lab", "negative_objects": ["smartphone"], "truth": [], "areas": [], "predictions": [([5, 5, 9, 9], 0.3)]},
        ]
        at_low = score_samples(samples, 0.25)
        self.assertEqual(at_low["negative_images_with_false_knife"]["count"], 1)
        self.assertEqual(at_low["by_knife_size"]["tiny <0.5%"]["recall"], 1.0)
        self.assertEqual(choose_threshold(samples, 0.0), 0.35)
        self.assertEqual(choose_threshold(samples, 1.0), 0.2)


if __name__ == "__main__":
    unittest.main()
