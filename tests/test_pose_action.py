from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from training.extract_clip_poses import assign_slots
from training.ingest_gmdcsa24 import parse_segments
from training.ingest_sphar import LABELS, SOURCES, parse_name
from training.pose_action_features import (
    FEATURES,
    PERSON_FEATURES,
    browser_cadence,
    mirror,
    window_features,
    window_spans,
)
from training.train_pose_action import (
    CLASSES,
    auroc,
    choose_threshold,
    export_model,
    exported_proba,
    full_proba,
    lying_down,
    main as train_main,
    sample_weights,
    window_label,
    window_report,
)

WINDOW = 30  # 3 s at the 10 Hz of the synthetic clips


def standing_person(x: float, y: float, height: float) -> np.ndarray:
    """33 MediaPipe joints of an upright person whose hips are at (x, y)."""
    joints = np.zeros((33, 3))
    joints[:, 2] = 0.9
    torso = height / 3
    joints[:, 0], joints[:, 1] = x, y - torso
    for index, dx, dy in [(0, 0, -1.4 * torso), (11, -0.3 * torso, -torso), (12, 0.3 * torso, -torso),
                          (13, -0.4 * torso, -0.5 * torso), (14, 0.4 * torso, -0.5 * torso),
                          (15, -0.4 * torso, 0), (16, 0.4 * torso, 0), (23, -0.2 * torso, 0), (24, 0.2 * torso, 0),
                          (25, -0.2 * torso, torso), (26, 0.2 * torso, torso), (27, -0.2 * torso, 2 * torso),
                          (28, 0.2 * torso, 2 * torso)]:
        joints[index, :2] = x + dx, y + dy
    return joints


def clip(frames: int, people: int = 1, punch: bool = False, fall: bool = False, scale: float = 1.0):
    kp = np.zeros((frames, 2, 33, 3), dtype=np.float32)
    present = np.zeros((frames, 2), dtype=bool)
    for f in range(frames):
        a = standing_person(100 * scale, 200 * scale, 150 * scale)
        if punch and f % 4 < 2:
            a[16, 0] += 60 * scale
        if fall and f > frames // 2:
            a[:, :2] = a[:, [1, 0]] - [100 * scale, -100 * scale]  # rotated onto its side
        kp[f, 0], present[f, 0] = a, True
        if people == 2:
            kp[f, 1], present[f, 1] = standing_person(180 * scale, 200 * scale, 150 * scale), True
    return kp, present, np.arange(frames, dtype=np.float32) / 10


class SpharNameTests(unittest.TestCase):
    def test_sources_and_groups(self):
        self.assertEqual(parse_name("utint_12_3_punch.mp4", "hitting"),
                         {"prefix": "utint", "action": "punch", "group": "utint-seq03"})
        self.assertEqual(parse_name("virat_VIRAT_S_010203_08_000895_000975_carrying_4.mp4", "walking"),
                         {"prefix": "virat", "action": "carrying", "group": "virat-scene0102"})
        self.assertEqual(parse_name("virat_VIRAT_S_000001_entering_vehicle_1.mp4", "sitting")["action"], "entering_vehicle")
        self.assertEqual(parse_name("bitint_box_0001.mp4", "hitting")["prefix"], "bitint")
        self.assertEqual(parse_name("casia_angleview_p01p02_fight_a1.mp4", "hitting")["group"], "casia-p01p02")

    def test_unlicensed_prefixes_are_ignored(self):
        for name in ("uccrime_Fighting002_x264_1.mp4", "okutama_1.1.1_walking_3.mp4", "ucarg_x.mp4"):
            self.assertIsNone(parse_name(name, "hitting"))

    def test_only_permissive_sources_train(self):
        self.assertEqual({k for k, v in SOURCES.items() if v["trainable"]}, {"utint", "virat", "meva"})
        self.assertEqual(LABELS[("utint", "punch")], "punching")
        self.assertEqual(LABELS[("utint", "hug")], "hard-negatives")
        self.assertEqual(LABELS[("virat", "gesturing")], "hard-negatives")


class GmdcsaTests(unittest.TestCase):
    def test_segments_tolerate_the_csv_typos(self):
        segments = parse_segments(" Falling (BW[1.5 to 5]; Standing [0 to 1.5")
        self.assertEqual([(s["label"], s["start_s"], s["end_s"]) for s in segments],
                         [("standing", 0.0, 1.5), ("falling", 1.5, 5.0)])
        self.assertEqual(parse_segments("Fall (FW)[0 to 3]")[0]["direction"], "FW")


class SlotTests(unittest.TestCase):
    def test_people_keep_their_slots_when_detection_order_flips(self):
        left, right = standing_person(100, 200, 150), standing_person(300, 200, 150)
        self.assertEqual(assign_slots([right, left], [np.array([100.0, 200.0]), np.array([300.0, 200.0])]), [1, 0])
        self.assertEqual(assign_slots([right], [np.array([100.0, 200.0]), np.array([300.0, 200.0])]), [1])
        self.assertEqual(assign_slots([left], [None, None]), [0])


class FeatureTests(unittest.TestCase):
    def test_shape_and_absent_second_person(self):
        features = window_features(*clip(WINDOW))
        self.assertEqual(features.shape, (FEATURES,))
        self.assertTrue(np.all(features[PERSON_FEATURES:] == 0))

    def test_scale_and_translation_do_not_change_features(self):
        a = window_features(*clip(WINDOW, people=2, punch=True))
        b = window_features(*clip(WINDOW, people=2, punch=True, scale=3.0))
        np.testing.assert_allclose(a, b, atol=1e-6)

    def test_too_few_poses_is_no_window(self):
        kp, present, t = clip(WINDOW)
        present[:16] = False
        self.assertIsNone(window_features(kp, present, t))
        self.assertIsNone(window_features(kp[:3], present[:3], t[:3]))

    def test_mirror_swaps_sides_and_undoes_itself(self):
        kp, present, t = clip(WINDOW, punch=True)
        flipped = mirror(kp, 400)
        np.testing.assert_allclose(mirror(flipped, 400), kp)
        self.assertAlmostEqual(float(flipped[0, 0, 15, 0]), 400 - float(kp[0, 0, 16, 0]))
        self.assertEqual(window_features(flipped, present, t).shape, (FEATURES,))

    def test_window_spans_slide_in_seconds(self):
        t = np.arange(50) / 10  # 4.9 s
        spans = window_spans(t)
        self.assertEqual(spans[0], (1, 31))
        self.assertEqual(spans[-1], (20, 50))
        self.assertTrue(all(t[hi - 1] - t[lo] < 3.0 for lo, hi in spans))
        self.assertEqual(window_spans(np.arange(12) / 10), [(0, 12)])

    def test_speeds_are_per_second_whatever_the_cadence(self):
        kp, present, t = clip(60, people=2, punch=True)
        dense = window_features(kp[:30], present[:30], t[:30])
        sparse = window_features(kp[:30:2], present[:30:2], t[:30:2])
        # Limb speed of a steady walk would match; here only the units must: same order of magnitude.
        self.assertLess(abs(np.log(dense[104] + 1e-9) - np.log(sparse[104] + 1e-9)), 3)

    def test_browser_cadence_gaps(self):
        t = np.arange(100) / 10
        picks = browser_cadence(t, np.random.default_rng(1))
        gaps = np.diff(t[picks])
        self.assertTrue(np.all(np.diff(picks) > 0))
        self.assertTrue(np.all((gaps >= 0.25) & (gaps <= 0.7)))
        self.assertTrue(15 <= len(picks) <= 31)

    def test_fall_tilts_and_punch_moves_the_wrist(self):
        still = window_features(*clip(WINDOW))
        punch = window_features(*clip(WINDOW, punch=True))
        fall = window_features(*clip(WINDOW, fall=True))
        tilt_max = 2 * 2 * 13 + 2 * 13 + 2 * 8 + 2
        self.assertGreater(fall[tilt_max], still[tilt_max] + 0.5)
        self.assertGreater(punch[:PERSON_FEATURES].sum(), still[:PERSON_FEATURES].sum())


class LabelTests(unittest.TestCase):
    def test_caucafall_onset_does_not_label_the_pre_fall_as_falling(self):
        record = {"visionai_label": "falling", "first_fall_s": 5.0}
        self.assertEqual(window_label(record, {"start_s": 0.0, "end_s": 3.0}), "other_normal")
        self.assertEqual(window_label(record, {"start_s": 4.0, "end_s": 7.0}), "falling")
        self.assertIsNone(window_label(record, {"start_s": 8.0, "end_s": 11.0}))

    record = {"visionai_label": "falling", "segments": [
        {"label": "walking", "start_s": 0.0, "end_s": 2.0}, {"label": "falling", "start_s": 3.0, "end_s": 6.0}]}

    def test_fall_clip_windows(self):
        self.assertEqual(window_label(self.record, {"start_s": 0.0, "end_s": 1.9}), "walking")
        self.assertEqual(window_label(self.record, {"start_s": 2.0, "end_s": 4.0}), "falling")
        self.assertIsNone(window_label(self.record, {"start_s": 1.5, "end_s": 3.5}))
        self.assertIsNone(window_label(self.record, {"start_s": 5.0, "end_s": 7.0}))

    def test_after_fall_windows_are_only_labelled_when_asked(self):
        late = {"start_s": 5.6, "end_s": 8.6}
        self.assertIsNone(window_label(self.record, late))
        self.assertEqual(window_label(self.record, late, "other_normal"), "other_normal")
        # Still the fall itself, and still ambiguous straddling the onset.
        self.assertEqual(window_label(self.record, {"start_s": 2.0, "end_s": 4.0}, "other_normal"), "falling")
        self.assertIsNone(window_label(self.record, {"start_s": 1.5, "end_s": 3.5}, "other_normal"))

    def test_deliberate_lie_down_windows_get_the_extra_weight(self):
        record = {"visionai_label": "normal", "segments": [
            {"label": "sitting", "start_s": 0.0, "end_s": 2.0}, {"label": "sleeping", "start_s": 2.0, "end_s": 6.0}]}
        sitting, lying = {"start_s": 0.0, "end_s": 1.5}, {"start_s": 2.5, "end_s": 5.5}
        self.assertFalse(lying_down(record, sitting))
        self.assertTrue(lying_down(record, lying))
        clip = {**record, "windows": [{**sitting, "label": "other_normal"}, {**lying, "label": "other_normal"},
                                      {**lying, "label": None}],
                "augmented_windows": [{**lying, "label": "falling"}]}
        self.assertEqual(sample_weights([clip], True, 5.0).tolist(), [1.0, 5.0, 1.0])
        self.assertEqual(sample_weights([clip], False, 5.0).tolist(), [1.0, 5.0])

    def test_folder_classes(self):
        self.assertEqual(window_label({"visionai_label": "punching"}, {"start_s": 0, "end_s": 2}), "fighting")
        self.assertEqual(window_label({"visionai_label": "hard-negatives"}, {"start_s": 0, "end_s": 2}),
                         "interaction_or_gesture")


class MetricTests(unittest.TestCase):
    def test_macro_f1_counts_classes_only_in_truth_or_predictions(self):
        class FixedModel:
            classes_ = np.arange(len(CLASSES))

            def predict_proba(self, X):
                # fighting -> fighting, falling -> walking: the missed class
                # and the spurious class must both contribute zero F1.
                return np.eye(len(CLASSES))[[0, 2]]

        with patch("training.train_pose_action.stack", return_value=(np.zeros((2, FEATURES)), np.array([0, 1]))):
            report = window_report(FixedModel(), [])
        self.assertEqual(report["macro_f1"], 0.3333)
        self.assertEqual(report["accuracy"], 0.5)
        self.assertEqual(report["recall"]["falling"], 0)
        self.assertEqual(report["precision"]["walking"], 0)

    def test_auroc(self):
        self.assertEqual(auroc([0.9, 0.8], [0.1, 0.2]), 1.0)
        self.assertEqual(auroc([0.5], [0.5]), 0.5)
        self.assertIsNone(auroc([], [0.1]))

    def test_threshold_separates_val(self):
        rows = [{"clip_class": "fighting", "fighting_score": s} for s in (0.7, 0.8)]
        rows += [{"clip_class": "walking", "fighting_score": s} for s in (0.1, 0.3)]
        self.assertTrue(0.3 < choose_threshold(rows, "fighting") <= 0.7)

    def test_conservative_threshold_uses_exact_false_positive_budget(self):
        rows = [{"clip_class": "running", "running_score": s} for s in (0.9999, 0.999, 0.92)]
        rows += [{"clip_class": "walking", "running_score": s} for s in (0.995, 0.2, 0.1)]
        threshold = choose_threshold(rows, "running", 0.02)
        self.assertGreater(threshold, 0.995)  # 1/3 cannot be rounded down to 0.
        self.assertLessEqual(threshold, 0.999)
        with self.assertRaises(ValueError):
            choose_threshold(rows[:3], "running", 0.02)


class ExportTests(unittest.TestCase):
    def test_exported_trees_match_scikit_learn(self):
        from sklearn.ensemble import HistGradientBoostingClassifier

        rng = np.random.default_rng(3)
        X = rng.normal(size=(300, FEATURES))
        y = np.array([0, 1, 2])[(X[:, 0] > 0).astype(int) + (X[:, 5] > 1).astype(int)]
        model = HistGradientBoostingClassifier(max_iter=20, max_leaf_nodes=7, random_state=0).fit(X, y)
        exported = export_model(model, {"fighting": 0.5, "falling": 0.5}, "browser")
        self.assertEqual(exported["kind"], "hgb")
        np.testing.assert_allclose(exported_proba(exported, X[:40]), full_proba(model, X[:40]), atol=1e-12)
        self.assertEqual(len(exported_proba(exported, X[:1])[0]), len(CLASSES))


class EndToEndTests(unittest.TestCase):
    def test_trains_on_synthetic_clips_and_refuses_leakage(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            poses = root / "poses"
            poses.mkdir()
            rng = np.random.default_rng(0)
            records = []
            kinds = {"punching": dict(people=2, punch=True), "hard-negatives": dict(people=2),
                     "falling": dict(fall=True), "walking": {}}
            for split, groups in (("train", range(6)), ("val", range(6, 8)), ("test", range(8, 10))):
                for g in groups:
                    for label, kw in kinds.items():
                        for n in range(3):
                            kp, present, t = clip(40, **kw)
                            kp[..., :2] += rng.normal(0, 1.5, kp[..., :2].shape)
                            sid = f"{label}-{g}-{n}"
                            np.savez(poses / f"{sid}.npz", kp=kp, present=present, t=t, width=400, height=400)
                            records.append({"sample_id": sid, "visionai_label": label, "split": split,
                                            "split_group": f"g{g}", "source": "synthetic", "trainable": True})
            manifest = root / "m.jsonl"
            manifest.write_text("\n".join(json.dumps(r) for r in records), encoding="utf-8")
            out = root / "report"
            self.assertEqual(train_main(["--manifest", str(manifest), "--poses", str(poses), "--out", str(out),
                                         "--checkpoint", str(root / "c.pkl"), "--folds", "3", "--models", "logreg"]), 0)
            report = json.loads((out / "pose-action-evaluation.json").read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "CANDIDATE_NOT_PROMOTED")
            self.assertGreaterEqual(report["test"]["fighting"]["auroc"], 0.9)
            self.assertGreaterEqual(report["test"]["falling"]["auroc"], 0.9)

            exported_path, fixture = root / "model.json", root / "fixture.json"
            self.assertEqual(train_main(["--manifest", str(manifest), "--poses", str(poses), "--out", str(out),
                                         "--checkpoint", str(root / "c.pkl"), "--folds", "2", "--models", "logreg",
                                         "--cadence", "browser", "--draws", "2", "--export", str(exported_path),
                                         "--fixture", str(fixture)]), 0)
            exported = json.loads(exported_path.read_text(encoding="utf-8"))
            self.assertEqual((exported["kind"], exported["cadence"]), ("logreg", "browser"))
            windows = json.loads(fixture.read_text(encoding="utf-8"))["windows"]
            self.assertTrue(windows)
            for window in windows:
                features = window_features(np.array(window["kp"]), np.array(window["present"], dtype=bool),
                                           np.array(window["t"]))
                np.testing.assert_allclose(features, window["features"], atol=1e-12)
                np.testing.assert_allclose(exported_proba(exported, features[None])[0], window["proba"], atol=1e-9)

            records[0]["split"] = "test"  # group g0 now in train and test
            manifest.write_text("\n".join(json.dumps(r) for r in records), encoding="utf-8")
            self.assertEqual(train_main(["--manifest", str(manifest), "--poses", str(poses), "--out", str(out),
                                         "--checkpoint", str(root / "c.pkl")]), 2)


if __name__ == "__main__":
    unittest.main()
