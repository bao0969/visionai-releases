import unittest

from training.extract_action_pose import crop_bounds, pose_belongs_to_target, project_crop_landmarks, source_timestamp_ms


def centered_pose(x, y):
    return [{"x": x, "y": y, "visibility": 0.9} for _ in range(33)]


class ExtractActionPoseTests(unittest.TestCase):
    def test_presentation_timestamps_are_not_reconstructed_from_average_fps(self):
        self.assertEqual(source_timestamp_ms(0, None), 0)
        self.assertEqual(source_timestamp_ms(200, 33.333), 200)
        for value, previous in ((0, 0), (10, 20), (-1, None), (float("nan"), None)):
            with self.subTest(value=value), self.assertRaises(ValueError):
                source_timestamp_ms(value, previous)

    def test_crop_keeps_source_pixel_origin_and_stays_inside_frame(self):
        for box in ([10, 20, 110, 240], [540, 300, 640, 480], [0, 0, 640, 480]):
            with self.subTest(box=box):
                x, y, width, height = crop_bounds(box, 640, 480)
                self.assertGreaterEqual(x, 0)
                self.assertGreaterEqual(y, 0)
                self.assertLessEqual(x + width, 640)
                self.assertLessEqual(y + height, 480)
                self.assertGreater(width, 1)
                self.assertGreater(height, 1)

    def test_square_padding_is_removed_when_projecting_back_to_source(self):
        points = project_crop_landmarks([
            {"x": 0.3, "y": 0.5, "visibility": 0.9},
            {"x": 0.05, "y": 0.5, "visibility": 0.9}],
            (100, 200, 80, 200), (60, 0), 200)
        self.assertEqual(points[0], {"x": 100, "y": 300, "visibility": 0.9})
        self.assertEqual(points[1]["visibility"], 0)

    def test_neighbour_in_same_crop_cannot_be_assigned_to_wrong_track(self):
        boxes = {1: [0, 0, 200, 400], 2: [100, 0, 300, 400]}
        pose = centered_pose(200, 200)
        self.assertFalse(pose_belongs_to_target(pose, 1, boxes))
        self.assertTrue(pose_belongs_to_target(pose, 2, boxes))

    def test_ambiguous_tie_or_missing_anchors_has_no_pose_assignment(self):
        boxes = {1: [0, 0, 200, 400], 2: [100, 0, 300, 400]}
        self.assertFalse(pose_belongs_to_target(centered_pose(150, 200), 1, boxes))
        pose = centered_pose(100, 200)
        for point in pose:
            point["visibility"] = 0
        self.assertFalse(pose_belongs_to_target(pose, 1, boxes))


if __name__ == "__main__":
    unittest.main()
