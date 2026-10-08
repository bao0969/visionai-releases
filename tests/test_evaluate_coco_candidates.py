"""training/evaluate_coco_candidates.py: matching, NMS and the false-rate base.

A candidate for the shared COCO detector is accepted on these numbers, so the
counting rules are pinned: one prediction per ground-truth box at IoU 0.5,
crowd boxes neither count nor punish, and only images without the class form
the false-positive base.
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from training.evaluate_coco_candidates import PERSON, PHONE, iou, matched_threshold, nms, score  # noqa: E402


def sample(persons=(), phones=(), crowd_persons=()):
    return {"truth": {PERSON: [list(b) for b in persons], PHONE: [list(b) for b in phones]},
            "crowd": {PERSON: [list(b) for b in crowd_persons]}, "area": 100 * 100}


class CountingTests(unittest.TestCase):
    def test_iou_and_nms_keep_the_best_of_overlapping_boxes(self):
        self.assertAlmostEqual(iou([0, 0, 10, 10], [5, 0, 15, 10]), 1 / 3)
        kept = nms([([0, 0, 10, 10], 0.9), ([1, 0, 11, 10], 0.8), ([50, 50, 60, 60], 0.7)])
        self.assertEqual([s for _, s in kept], [0.9, 0.7])

    def test_one_prediction_matches_one_truth(self):
        samples = [sample(phones=[[0, 0, 10, 10], [1, 0, 11, 10]])]
        preds = [{PERSON: [], PHONE: [([0, 0, 10, 10], 0.9)]}]
        result = score(samples, preds, PHONE, 0.5)
        self.assertEqual((result["recall"], result["boxes"]), (0.5, 2))

    def test_threshold_and_negative_base(self):
        samples = [sample(phones=[[0, 0, 10, 10]]), sample(), sample()]
        preds = [{PHONE: [([0, 0, 10, 10], 0.4)], PERSON: []},
                 {PHONE: [([0, 0, 5, 5], 0.6)], PERSON: []},
                 {PHONE: [], PERSON: []}]
        low = score(samples, preds, PHONE, 0.3)
        self.assertEqual((low["recall"], low["negative_images_with_box"], low["negative_images"]), (1.0, 0.5, 2))
        high = score(samples, preds, PHONE, 0.5)
        self.assertEqual(high["recall"], 0.0)

    def test_a_box_on_a_crowd_region_is_not_a_false_positive(self):
        samples = [sample(persons=[[0, 0, 10, 10]], crowd_persons=[[50, 50, 90, 90]])]
        preds = [{PERSON: [([0, 0, 10, 10], 0.9), ([50, 50, 90, 90], 0.9)], PHONE: []}]
        self.assertEqual(score(samples, preds, PERSON, 0.3)["false_boxes_per_image"], 0.0)

    def test_small_people_can_be_left_out_without_becoming_false_positives(self):
        samples = [sample(persons=[[0, 0, 2, 2], [0, 0, 50, 50]])]
        preds = [{PERSON: [([0, 0, 2, 2], 0.9), ([0, 0, 50, 50], 0.9)], PHONE: []}]
        result = score(samples, preds, PERSON, 0.3, min_area=0.01)
        self.assertEqual((result["recall"], result["boxes"], result["false_boxes_per_image"]), (1.0, 1, 0.0))

    def test_matched_threshold_is_the_lowest_within_the_baseline_rate(self):
        samples = [sample(), sample(), sample(), sample()]
        preds = [{PHONE: [([0, 0, 5, 5], s)], PERSON: []} for s in (0.12, 0.22, 0.32, 0.42)]
        self.assertEqual(matched_threshold(samples, preds, PHONE, 0.5), 0.25)


if __name__ == "__main__":
    unittest.main()
