import copy
import unittest

import numpy as np

from training.action_pose_bridge import COCO17_FROM_MEDIAPIPE33, build_action_clip, mediapipe_to_coco17


def landmarks():
    return [{"x": i / 40, "y": (i + 1) / 40, "visibility": 0.9} for i in range(33)]


def legacy_clip():
    return {"sample_id": "fixture-not-a-camera-benchmark", "status": "OK", "single_person_reviewed": True, "width": 640, "height": 480,
            "frames": [{"timestamp_ms": i * 40, "people": [landmarks()]} for i in range(20)]}


class ActionPoseBridgeTests(unittest.TestCase):
    def test_mapping_pixels_visibility_and_no_double_scaling(self):
        points, scores = mediapipe_to_coco17(landmarks(), 640, 480, "normalized")
        for i, source in enumerate(COCO17_FROM_MEDIAPIPE33):
            np.testing.assert_allclose(points[i], [source / 40 * 640, (source + 1) / 40 * 480])
        np.testing.assert_allclose(scores, 0.9)
        clip = build_action_clip(legacy_clip())
        roundtrip = build_action_clip(clip.to_json())
        np.testing.assert_array_equal(roundtrip.keypoint, clip.keypoint)
        np.testing.assert_array_equal(roundtrip.keypoint_score, clip.keypoint_score)
        self.assertTrue(roundtrip.quality["visibility_is_score_proxy"])

    def test_model_payload_is_coco17_and_each_inference_gets_a_copy(self):
        clip = build_action_clip(legacy_clip())
        data = clip.mmaction_input()
        self.assertEqual(data["img_shape"], (480, 640))
        self.assertEqual(data["keypoint"].shape, (1, 20, 17, 2))
        self.assertEqual(data["keypoint_score"].shape, (1, 20, 17))
        self.assertEqual(data["label"], -1)
        data["keypoint"][:] = -100
        self.assertTrue(np.all(clip.keypoint >= 0))

    def test_untracked_multiple_people_are_rejected(self):
        payload = legacy_clip()
        payload["frames"][0]["people"].append(landmarks())
        with self.assertRaisesRegex(ValueError, "untracked multi-person"):
            build_action_clip(payload)

    def test_track_identity_survives_input_order_changes(self):
        payload = build_action_clip(legacy_clip()).to_json()
        payload["expected_track_ids"] = ["alice", "bob"]
        for i, frame in enumerate(payload["frames"]):
            a = frame["people"][0]
            a["track_id"] = "alice"
            b = copy.deepcopy(a)
            b["track_id"] = "bob"
            for joint in b["landmarks"]:
                joint[0] += 100
            frame["people"] = [a, b] if i % 2 == 0 else [b, a]
        clip = build_action_clip(payload)
        self.assertEqual(clip.track_ids, ("alice", "bob"))
        np.testing.assert_allclose(clip.keypoint[1, :, :, 0] - clip.keypoint[0, :, :, 0], 100)

    def test_invalid_timing_and_sparse_posture_cadence_are_rejected(self):
        for kind in ("duplicate", "reverse", "gap", "sparse"):
            with self.subTest(kind=kind):
                payload = legacy_clip()
                if kind == "duplicate":
                    payload["frames"][1]["timestamp_ms"] = 0
                elif kind == "reverse":
                    payload["frames"][1]["timestamp_ms"] = -1
                elif kind == "gap":
                    for frame in payload["frames"][1:]:
                        frame["timestamp_ms"] += 1000
                else:
                    for i, frame in enumerate(payload["frames"]):
                        frame["timestamp_ms"] = i * 200
                with self.assertRaises(ValueError):
                    build_action_clip(payload)

    def test_missing_or_nonfinite_landmarks_never_become_confident_poses(self):
        for bad in (float("nan"), float("inf"), True):
            with self.subTest(bad=bad):
                payload = legacy_clip()
                payload["frames"][0]["people"][0][11]["x"] = bad
                with self.assertRaises(ValueError):
                    build_action_clip(payload)
        payload = legacy_clip()
        for frame in payload["frames"]:
            for joint in frame["people"][0]:
                joint["visibility"] = None
        with self.assertRaisesRegex(ValueError, "insufficient visible"):
            build_action_clip(payload)

    def test_short_and_empty_pose_clips_are_rejected(self):
        payload = legacy_clip()
        payload["frames"] = payload["frames"][:5]
        with self.assertRaises(ValueError):
            build_action_clip(payload)
        payload = legacy_clip()
        for frame in payload["frames"]:
            frame["people"] = []
        with self.assertRaisesRegex(ValueError, "no tracked skeletons"):
            build_action_clip(payload)

    def test_missing_frames_are_zero_scored_and_bounded(self):
        payload = legacy_clip()
        payload["frames"][4]["people"] = []
        clip = build_action_clip(payload)
        self.assertTrue(np.all(clip.keypoint_score[:, 4] == 0))
        self.assertEqual(clip.quality["visible_frame_share"]["single-person"], 19 / 20)
        self.assertFalse(clip.quality["camera_accuracy_verified"])

    def test_detected_participant_without_pose_cannot_silently_disappear(self):
        payload = build_action_clip(legacy_clip()).to_json()
        payload["expected_track_ids"].append("missing-participant")
        with self.assertRaisesRegex(ValueError, "missing-participant: 0/20"):
            build_action_clip(payload)

    def test_unreviewed_single_detection_legacy_clip_has_no_identity_guarantee(self):
        payload = legacy_clip()
        payload.pop("single_person_reviewed")
        with self.assertRaisesRegex(ValueError, "single_person_reviewed"):
            build_action_clip(payload)

    def test_irregular_sampling_is_not_disguised_by_high_average_fps(self):
        payload = legacy_clip()
        for frame in payload["frames"][10:]:
            frame["timestamp_ms"] += 200
        with self.assertRaisesRegex(ValueError, "irregular pose cadence"):
            build_action_clip(payload)

    def test_declared_participant_set_cannot_expand_silently(self):
        payload = build_action_clip(legacy_clip()).to_json()
        payload["frames"][0]["people"][0]["track_id"] = "undeclared-person"
        with self.assertRaisesRegex(ValueError, "undeclared track_id"):
            build_action_clip(payload)
        payload["expected_track_ids"] = []
        with self.assertRaisesRegex(ValueError, "declare one or two"):
            build_action_clip(payload)


if __name__ == "__main__":
    unittest.main()
