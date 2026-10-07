"""knife-v3 dataset helpers.

v3 is scored against v2, so the property that matters is that neither model is
tested on an image it trained on: local images keep v2's split, and test
near-copies of any training image are removed. The Open Images and COCO
selections are pinned too: a group-of or crowd box would teach a wrong box.
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from training.prepare_knife_v3_dataset import (
    boxes_intersect, coco_hard_negatives, coco_knives_at_hand, drop_test_copies, id_split, inherit_v2_splits, open_images_knives,
)

KNIFE, KITCHEN, HAND, PERSON = "/m/04ctx", "/m/058qzx", "/m/0k65p", "/m/01g317"


def row(image, label, x1, x2, y1, y2, group="0", depiction="0"):
    return {"ImageID": image, "LabelName": label, "XMin": str(x1), "XMax": str(x2), "YMin": str(y1),
            "YMax": str(y2), "IsGroupOf": group, "IsDepiction": depiction}


class OpenImagesTests(unittest.TestCase):
    def test_usable_knife_boxes_become_yolo_lines(self):
        rows = [row("a", KNIFE, 0.4, 0.5, 0.1, 0.6), row("a", KITCHEN, 0.0, 0.1, 0.0, 0.1),
                row("a", HAND, 0.35, 0.55, 0.5, 0.7)]
        self.assertEqual(open_images_knives(rows), {"a": ["0 0.45000000 0.35000000 0.10000000 0.50000000",
                                                         "0 0.05000000 0.05000000 0.10000000 0.10000000"]})

    def test_group_of_or_depiction_knife_drops_the_image(self):
        self.assertEqual(open_images_knives([row("a", KNIFE, 0.4, 0.5, 0.1, 0.6),
                                             row("a", KNIFE, 0.0, 0.1, 0.0, 0.1, group="1")]), {})
        self.assertEqual(open_images_knives([row("a", KNIFE, 0.4, 0.5, 0.1, 0.6, depiction="1")]), {})

    def test_truncated_row_is_ignored(self):
        broken = {"ImageID": "a", "LabelName": KNIFE, "XMin": "0.4", "XMax": None}
        self.assertEqual(open_images_knives([broken]), {})

    def test_id_split_is_stable_and_mostly_train(self):
        splits = [id_split(f"{i:016x}") for i in range(2000)]
        self.assertEqual(splits, [id_split(f"{i:016x}") for i in range(2000)])
        self.assertGreater(splits.count("train"), 1400)
        self.assertGreater(splits.count("test"), 120)


def coco(annotations, width=200, height=100):
    return {"images": [{"id": 1, "file_name": "1.jpg", "width": width, "height": height}],
            "annotations": [{"image_id": 1, "category_id": c, "bbox": b, "iscrowd": crowd}
                            for c, b, crowd in annotations]}


class CocoTests(unittest.TestCase):
    def test_knife_overlapping_a_person_is_kept_with_every_knife(self):
        chosen = coco_knives_at_hand(coco([(49, [20, 10, 20, 40], 0), (49, [180, 0, 10, 10], 0),
                                           (1, [0, 0, 60, 100], 0)]))
        self.assertEqual(chosen[1]["lines"], ["0 0.15000000 0.30000000 0.10000000 0.40000000",
                                              "0 0.92500000 0.05000000 0.05000000 0.10000000"])

    def test_knife_away_from_people_or_crowd_knife_is_dropped(self):
        self.assertEqual(coco_knives_at_hand(coco([(49, [150, 0, 10, 10], 0), (1, [0, 0, 60, 100], 0)])), {})
        self.assertEqual(coco_knives_at_hand(coco([(49, [20, 10, 20, 40], 0), (49, [0, 0, 50, 50], 1),
                                                   (1, [0, 0, 60, 100], 0)])), {})

    def test_box_past_the_image_edge_is_clipped(self):
        chosen = coco_knives_at_hand(coco([(49, [180, 0, 40, 10], 0), (1, [150, 0, 50, 100], 0)]))
        self.assertEqual(chosen[1]["lines"], ["0 0.95000000 0.05000000 0.10000000 0.10000000"])

    def test_hard_negative_needs_a_person_and_a_confuser_and_no_knife(self):
        phone = coco([(1, [0, 0, 60, 100], 0), (77, [10, 10, 5, 5], 0)])
        self.assertEqual(coco_hard_negatives(phone), {1: {"file_name": "1.jpg", "objects": ["smartphone"]}})
        self.assertEqual(coco_hard_negatives(coco([(77, [10, 10, 5, 5], 0)])), {})
        self.assertEqual(coco_hard_negatives(coco([(1, [0, 0, 60, 100], 0), (62, [0, 0, 5, 5], 0)])), {})
        self.assertEqual(coco_hard_negatives(coco([(1, [0, 0, 60, 100], 0), (77, [10, 10, 5, 5], 0),
                                                   (49, [150, 0, 10, 10], 0)])), {})

    def test_touching_edges_do_not_intersect(self):
        self.assertFalse(boxes_intersect((0, 0, 1, 1), (1, 0, 2, 1)))
        self.assertTrue(boxes_intersect((0, 0, 1, 1), (0.9, 0.9, 2, 2)))


class V2SplitTests(unittest.TestCase):
    V2 = [{"sha256": "s1", "group": "sohas-lab:AB", "split": "test"},
          {"sha256": "s2", "group": "sohas-web:knife-1", "split": "train"}]

    def test_same_file_keeps_v2_split_and_group(self):
        records = [{"sha256": "s1", "group": "sohas-lab:other"}]
        decided = inherit_v2_splits(records, self.V2)
        self.assertEqual((records[0]["split"], records[0]["group"]), ("test", "sohas-lab:AB"))
        self.assertEqual(decided["same_file_in_v2"], 1)

    def test_new_file_of_a_known_group_keeps_the_group_split(self):
        records = [{"sha256": "new", "group": "sohas-web:knife-1"}]
        inherit_v2_splits(records, self.V2)
        self.assertEqual(records[0]["split"], "train")

    def test_unknown_group_and_preassigned_records_are_left_alone(self):
        records = [{"sha256": "new", "group": "sohas-web:never"}, {"sha256": "s1", "group": "x", "split": "val"}]
        inherit_v2_splits(records, self.V2)
        self.assertNotIn("split", records[0])
        self.assertEqual(records[1]["split"], "val")

    def test_test_near_copy_of_v2_training_image_is_dropped(self):
        v2 = [{"split": "train", "dhash": "00000000000000ff"}]
        records = [{"split": "test", "dhash": "00000000000000fe"},   # 1 bit away
                   {"split": "test", "dhash": "ffffffff00000000"},
                   {"split": "train", "dhash": "00000000000000ff"}]
        kept, dropped = drop_test_copies(records, v2)
        self.assertEqual(dropped, 1)
        self.assertEqual([r["dhash"] for r in kept], ["ffffffff00000000", "00000000000000ff"])


if __name__ == "__main__":
    unittest.main()
