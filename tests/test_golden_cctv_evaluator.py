import unittest

from training.evaluate_golden_cctv import (
    evaluate_golden,
    mine_errors,
    validate_dataset,
)


def sample(sample_id, behavior, split, video, timestamp, truth, prediction, **camera):
    return {
        "schema_version": "1.0",
        "sample_id": sample_id,
        "split": split,
        "session_id": f"session-{video}",
        "video_id": video,
        "media_path": f"clips/{video}.mp4",
        "timestamp_ms": timestamp,
        "behavior": behavior,
        "ground_truth": truth,
        "prediction": prediction,
        "camera": {
            "camera_id": "cam-1", "view": "high-angle",
            "distance": camera.get("distance", "medium"),
            "occlusion": camera.get("occlusion", "none"),
            "lighting": camera.get("lighting", "indoor"),
        },
        "near_duplicate_group": f"{video}-segment-1",
        "notes": "",
        "provenance": {"source": "user-cctv", "license": "owner-authorized", "usable": True},
        "review": {"status": "approved", "reviewer": "reviewer-1", "reviewed_at": "2026-09-04T00:00:00Z"},
    }


class GoldenCctvEvaluatorTests(unittest.TestCase):
    def test_rejects_video_session_and_duplicate_leakage_across_splits(self):
        base = sample("a", "phone_use", "development", "v1", 0,
                      [{"label": "not_using_phone", "person_id": "p1", "bbox": [0, 0, 10, 10]}], [])
        leaked = {**sample("b", "phone_use", "validation", "v1", 1000,
                           [{"label": "not_using_phone", "person_id": "p1", "bbox": [0, 0, 10, 10]}], []),
                  "session_id": "another-session"}
        with self.assertRaisesRegex(ValueError, "video_id.*multiple splits"):
            validate_dataset([base, leaked])

        duplicate = {**sample("c", "phone_use", "validation", "v2", 0,
                              [{"label": "not_using_phone", "person_id": "p2", "bbox": [0, 0, 10, 10]}], []),
                     "session_id": "session-v2", "near_duplicate_group": base["near_duplicate_group"]}
        with self.assertRaisesRegex(ValueError, "near_duplicate_group.*multiple splits"):
            validate_dataset([base, duplicate])

    def test_phone_reports_binary_counts_per_person_and_metadata(self):
        records = [
            sample("p1", "phone_use", "validation", "v1", 0,
                   [{"label": "using_phone", "person_id": "a", "track_id": "ta", "bbox": [0, 0, 10, 10]}],
                   [{"label": "using_phone", "person_id": "a", "track_id": "ta", "bbox": [0, 0, 10, 10], "confidence": .9}], distance="near"),
            sample("p2", "phone_use", "validation", "v1", 1000,
                   [{"label": "not_using_phone", "person_id": "b", "track_id": "tb", "bbox": [20, 0, 30, 10]}],
                   [{"label": "using_phone", "person_id": "b", "track_id": "tb", "bbox": [20, 0, 30, 10], "confidence": .8}], distance="far"),
        ]
        result = evaluate_golden(records, split="validation")
        phone = result["behaviors"]["phone_use"]
        self.assertEqual((phone["tp"], phone["fp"], phone["fn"], phone["tn"]), (1, 1, 0, 0))
        self.assertEqual(phone["breakdowns"]["distance"]["far"]["fp"], 1)
        self.assertEqual(phone["per_track"]["v1:ta"]["tp"], 1)
        self.assertEqual(phone["per_track"]["v1:tb"]["fp"], 1)
        self.assertEqual(phone["temporal"]["false_alert_duration_ms"], 0)

    def test_posture_reports_confusion_and_track_flip_statistics(self):
        records = [
            sample("s1", "posture", "validation", "v1", 0,
                   [{"label": "standing", "person_id": "a", "track_id": "ta", "bbox": [0, 0, 10, 20]}],
                   [{"label": "standing", "person_id": "a", "track_id": "ta", "bbox": [0, 0, 10, 20], "confidence": .9}]),
            sample("s2", "posture", "validation", "v1", 1000,
                   [{"label": "standing", "person_id": "a", "track_id": "ta", "bbox": [0, 0, 10, 20]}],
                   [{"label": "sitting", "person_id": "a", "track_id": "ta", "bbox": [0, 0, 10, 20], "confidence": .7}]),
            sample("s3", "posture", "validation", "v1", 2000,
                   [{"label": "standing", "person_id": "a", "track_id": "ta", "bbox": [0, 0, 10, 20]}],
                   [{"label": "standing", "person_id": "a", "track_id": "ta", "bbox": [0, 0, 10, 20], "confidence": .8}]),
        ]
        posture = evaluate_golden(records, split="validation")["behaviors"]["posture"]
        self.assertEqual(posture["confusion"]["standing"]["sitting"], 1)
        self.assertEqual(posture["temporal"]["prediction_flips"], 2)
        self.assertEqual(posture["temporal"]["truth_flips"], 0)
        self.assertEqual(posture["per_track"]["v1:ta"]["correct"], 2)
        self.assertEqual(posture["per_track"]["v1:ta"]["incorrect"], 1)

    def test_knife_sweeps_thresholds_with_iou_and_reports_tn_by_frame(self):
        records = [
            sample("k1", "knife", "validation", "v1", 0,
                   [{"label": "knife", "bbox": [0, 0, 10, 10]}],
                   [{"label": "knife", "bbox": [0, 0, 10, 10], "confidence": .8}], lighting="low_light"),
            sample("k2", "knife", "validation", "v2", 0, [],
                   [{"label": "knife", "bbox": [20, 20, 30, 30], "confidence": .4}], lighting="indoor"),
        ]
        knife = evaluate_golden(records, split="validation", thresholds=[.3, .5])["behaviors"]["knife"]
        self.assertEqual((knife["thresholds"]["0.3"]["tp"], knife["thresholds"]["0.3"]["fp"]), (1, 1))
        self.assertEqual((knife["thresholds"]["0.5"]["tp"], knife["thresholds"]["0.5"]["tn"]), (1, 1))

    def test_mines_reproducible_behavior_error_buckets(self):
        record = sample("err", "phone_use", "development", "v1", 0,
                        [{"label": "not_using_phone", "person_id": "a", "bbox": [0, 0, 10, 10]}],
                        [{"label": "using_phone", "person_id": "a", "bbox": [0, 0, 10, 10], "confidence": .9}])
        record["error_tags"] = ["hand_near_face", "multiple_person_confusion"]
        errors = mine_errors([record])
        self.assertEqual(errors[0]["sample_id"], "err")
        self.assertEqual(errors[0]["kind"], "hard_negative")
        self.assertEqual(errors[0]["buckets"], ["hand_near_face", "multiple_person_confusion"])

    def test_final_test_rejects_threshold_sweep(self):
        record = sample("sealed", "knife", "final_test", "sealed-video", 0, [], [])
        with self.assertRaisesRegex(ValueError, "exactly one locked threshold"):
            evaluate_golden([record], split="final_test", thresholds=[.3, .5])

    def test_rejects_unknown_camera_buckets(self):
        record = sample("bad-bucket", "knife", "development", "v1", 0, [], [])
        record["camera"]["lighting"] = "sometimes-dark"
        with self.assertRaisesRegex(ValueError, "camera.lighting"):
            validate_dataset([record])

    def test_empty_data_is_data_gap(self):
        self.assertEqual(evaluate_golden([], split="final_test")["status"], "DATA_GAP")


if __name__ == "__main__":
    unittest.main()
