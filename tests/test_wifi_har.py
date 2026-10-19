"""Synthetic unit fixtures only: never benchmark evidence."""
from dataclasses import replace
from pathlib import Path
import json

import numpy as np
import pytest
import torch

from training.wifi_har.data import (Recording, duplicate_audit, make_windows, normalize_window,
                                    training_reference, window_hashes)
from training.wifi_har.metrics import metrics
from training.wifi_har.models import MODELS, Classifier, augment, statistics
from training.wifi_har.splits import Fold, assert_disjoint, build_folds
from training.wifi_har.controls import binary_auc, build_controls
from training.wifi_har.experiment_report import annotate_primary_readme
from training.wifi_har.experiment_support import experiment_augment, fit_augmentation, measured
from training.wifi_har.reference import assert_reference_safe, make_reference_plan, reference_windows
from training.wifi_har.uplink import post_windows, simulate_queue


def record(dataset, session, group, label=0, receiver="RX1", environment="lab"):
    return Recording(f"{dataset}/{session}-{receiver}", dataset, f"{dataset}/{session}", group, environment,
                     receiver, label, 0 if label == 0 else 1, Path("unused"), Path("unused"), "train", "S3")


def catalogue():
    rows = []
    for k in range(1, 4):
        for rx in ("RX1", "RX2"):
            for label in (1, 2):
                rows.append(record("buet", f"S0{k}_{label}", f"S0{k}", label, rx))
            for j in (k, k + 3, k + 6):
                rows.append(record("buet", f"empty_{j:02}", f"empty-fold-{k}", receiver=rx))
    for env in ("bedroom", "living_room", "hobby_room"):
        for label in range(3):
            for session in range(2):
                rows.append(record("espectre", f"{env}_{label}_{session}", env, label, "device", env))
    return rows


def test_group_splits_and_paired_receivers():
    records = catalogue()
    folds = build_folds(records)
    assert len(folds) == 8
    for fold in folds:
        assert_disjoint(records, fold)
        for partition in ("train", "val", "test", "calibration_reserved"):
            indices = getattr(fold, partition)
            sessions = {records[i].session for i in indices}
            for session in sessions:
                assert {i for i, r in enumerate(records) if r.session == session} <= set(indices)
        for room, i in fold.calibration.items():
            assert records[i].board_room == room
            assert records[i].label == 0
            assert i in fold.train or i in fold.calibration_reserved
            assert i not in fold.test and i not in fold.val
    for k, fold in enumerate(folds[:3], start=1):
        test_empty = {records[i].session.split("/")[1] for i in fold.test if records[i].label == 0}
        assert test_empty == {f"empty_{j:02}" for j in (k, k + 3, k + 6)}


def test_detect_session_or_group_leakage():
    records = [record("buet", "one", "S01"), record("buet", "one", "S01", receiver="RX2")]
    with pytest.raises(ValueError, match="session crosses"):
        assert_disjoint(records, Fold("bad", [0], [], [1], {}, []))
    records[1] = replace(records[1], session="buet/two")
    with pytest.raises(ValueError, match="group crosses"):
        assert_disjoint(records, Fold("bad", [0], [], [1], {}, []))


def test_augmentation_is_train_only_and_preserves_mask():
    torch.manual_seed(7)
    x = torch.ones(8, 50, 11)
    x[:, :, 10] = torch.arange(50) % 2
    assert augment(x, False, 8) is x
    augmented = augment(x, True, 8)
    assert not torch.equal(augmented, x)
    assert torch.equal(x[:, :, 8:10], augmented[:, :, 8:10])
    assert set(augmented[:, :, 10].unique().tolist()) <= {0.0, 1.0}
    assert torch.all(x[:, :, :8] == 1)


def test_window_normalization_has_no_session_or_test_fit():
    x = np.arange(50 * 11, dtype=np.float32).reshape(50, 11)
    original = x.copy()
    first = normalize_window(x, 8)
    unrelated_test = normalize_window(x * 1e6, 8)
    assert np.isfinite(unrelated_test).all()
    np.testing.assert_array_equal(normalize_window(x, 8), first)
    np.testing.assert_array_equal(x, original)
    np.testing.assert_array_equal(first[:, 8:], x[:, 8:])


def test_reference_never_reads_validation_test_or_calibration():
    records = catalogue()
    empty = next(r for r in records if r.label == 0)
    train = {empty.id}
    read = []
    def loader(r):
        assert r.id in train
        read.append(r.id)
        return np.ones(8)
    assert training_reference(records, train, empty.board_room, loader).shape == (8,)
    assert read == [empty.id]
    assert training_reference(records, train, "unknown-room", loader) is None
    assert training_reference(records, set(), empty.board_room, lambda _: pytest.fail("test read")) is None


def synthetic_session(duration_ms=20000):
    reports = [{"timeMs": t, "amplitude": list(range(8)), "jitter": 0.1} for t in range(200, duration_ms + 1, 200)]
    ticks = np.arange(0, duration_ms + 1, 25, dtype=np.int64) * 1000
    rng = np.random.default_rng(3)
    csi = rng.integers(-30, 31, size=(len(ticks), 512), dtype=np.int8)
    return reports, csi, ticks


def test_matched_windows_device_clock_masks_and_boundaries():
    reports, csi, ticks = synthetic_session()
    a, b, starts = make_windows(reports, csi, ticks)
    assert a.shape == (3, 50, 11)
    assert b.shape == (3, 200, 32)
    np.testing.assert_array_equal(starts, [5000, 7500, 10000])
    assert np.all(a[:, :, 9:] == 0)  # missing jitterSlow + availability
    short = synthetic_session(9000)
    aa, bb, _ = make_windows(*short)
    assert len(aa) == len(bb) == 0  # cannot borrow frames from another session
    assert np.isfinite(a).all() and np.isfinite(b).all()


def test_gap_windows_are_rejected():
    reports, csi, ticks = synthetic_session()
    keep = (ticks < 8000000) | (ticks > 9000000)
    a, b, _ = make_windows(reports, csi[keep], ticks[keep])
    assert len(a) == len(b) == 1


def test_duplicate_check_float32_exact_bytes_cross_splits():
    x = np.zeros((4, 50, 11), dtype=np.float64)
    x[2] += 1
    hashes = window_hashes(x)
    duplicates = duplicate_audit(hashes, {"train": [0, 1], "val": [2], "test": [3]})
    assert len(duplicates) == 1
    assert duplicates[0]["first_split"] == "train"
    assert duplicates[0]["second_split"] == "test"
    assert duplicate_audit(hashes, {"train": [0, 1], "test": [2]}) == []


@pytest.mark.parametrize("kind", MODELS)
@pytest.mark.parametrize("channels,hz,steps", [(11, 5, 50), (32, 20, 200)])
def test_models_finite_and_small(kind, channels, hz, steps):
    torch.set_num_threads(8)
    model = Classifier(kind, channels, 3, hz)
    x = torch.randn(2, steps, channels)
    result = model(x)
    assert result.shape == (2, 3)
    assert torch.isfinite(result).all()
    result.sum().backward()
    assert sum(p.numel() for p in model.parameters()) < 20000


def test_statistics_constant_channels_and_false_presence_units():
    assert torch.isfinite(statistics(torch.ones(3, 50, 11), 5)).all()
    m = metrics([0, 0, 1, 2], [1, 0, 1, 2])
    assert m["empty_false_presence_rate"] == 0.5
    assert m["static_recall"] == 1
    assert m["false_presence_window_decisions_per_hour"] == 720
    assert m["confusion"] == [[1, 1, 0], [0, 1, 0], [0, 0, 1]]
    no_empty = metrics([1, 2], [1, 2])
    assert no_empty["empty_false_presence_rate"] is None
    assert no_empty["class_support"] == [0, 1, 1]
    assert no_empty["missing_test_classes"] == [0]
    with pytest.raises(ValueError, match="length"):
        metrics([0], [])


def test_queue_matches_ts_golden_trace_and_keeps_backlog():
    # Same event order and input as a separately executed JS queue trace,
    # stripped of runMonitor/network I/O. This is a unit fixture, not evidence.
    reports = [{"timeMs": 200 + i * 200} for i in range(201)]
    posts, audit = simulate_queue(reports)
    assert [p.time_ms for p in posts] == [4200, 14200, 24200, 34200]
    assert [p.line_count for p in posts] == [26, 30, 30, 30]
    assert posts[0].report_indices == list(range(21))
    assert posts[1].report_indices == list(range(38, 63))
    assert posts[2].report_indices == list(range(88, 113))
    assert posts[3].report_indices == list(range(138, 163))
    assert audit == {"dropped_lines": 86, "dropped_reports": 72, "undelivered_tail_reports": 33}
    assert len({i for p in posts for i in p.report_indices}) == sum(len(p.report_indices) for p in posts)
    _, full_rate = simulate_queue(reports, interval_ms=4000)
    assert full_rate["dropped_lines"] == 0
    with pytest.raises(ValueError, match="increasing"):
        simulate_queue([{"timeMs": 200}, {"timeMs": 200}])


def test_post_windows_use_same_ids_and_never_normalize_dropped_reports(monkeypatch):
    import training.wifi_har.uplink as uplink
    reports, csi, ticks = synthetic_session(40000)
    a, _, starts = make_windows(reports, csi, ticks)
    rec = record("buet", "unit", "unit")
    monkeypatch.setattr(uplink, "read_reports", lambda _: reports)
    result = post_windows([rec], np.zeros(len(a), int), starts, a)
    np.testing.assert_array_equal(starts[result["indices"]], [5000, 15000, 25000])
    assert result["A25"].shape == (3, 25, 11)
    assert result["A50m"].shape == (3, 50, 12)
    assert np.all(result["A50m"][:, :, 11].sum(axis=1) == 25)
    for i in range(3):
        mask = result["A50m"][i, :, 11].astype(bool)
        np.testing.assert_array_equal(result["A50m"][i, mask, :11], result["A25"][i])
        assert np.all(result["A50m"][i, ~mask, :11] == 0)
    # Change only undelivered reports IN THE FIRST PAIRED WINDOW. A25/mask
    # must not see that shape or use its scalar normalization statistics.
    original = result["A25"][0].copy()
    for r in reports:
        if 5000 <= r["timeMs"] < 7800:
            r["amplitude"] = [50000] * 8
    changed = post_windows([rec], np.zeros(len(a), int), starts, a)
    np.testing.assert_array_equal(changed["A25"][0], original)


@pytest.mark.parametrize("representation,channels,steps", [("A50m", 12, 50), ("A-ref", 19, 50), ("B-ref", 64, 200)])
def test_experiment_augmentation_keeps_masks_and_fixed_references(representation, channels, steps):
    torch.manual_seed(9)
    x = torch.randn(4, steps, channels)
    if representation == "A50m":
        x[:, :, 11] = 0
        x[:, 10:35, 11] = 1
        x[:, :, :11] *= x[:, :, 11:12]
    else:
        width, amplitude = (11, 8) if representation == "A-ref" else (32, 32)
        reference = torch.randn(4, 1, amplitude)
        x[:, :, width:] = x[:, :, :amplitude] - reference
    before = x.clone()
    assert experiment_augment(x, False, representation) is x
    result = experiment_augment(x, True, representation)
    assert torch.equal(x, before)
    if representation == "A50m":
        assert set(result[:, :, 11].unique().tolist()) == {0.0, 1.0}
        assert torch.all(result[:, :, 11].sum(1) == 25)
        assert torch.all(result[:, :, :11][result[:, :, 11] == 0] == 0)
    else:
        torch.testing.assert_close(result[:, :, :amplitude] - result[:, :, width:], reference.expand(-1, steps, -1))


def test_fit_hook_is_scoped_and_restored_on_failure():
    import training.wifi_har.train as trainer
    original = trainer.augment
    with pytest.raises(RuntimeError, match="unit failure"):
        with fit_augmentation("A50m"):
            assert trainer.augment is not original
            raise RuntimeError("unit failure")
    assert trainer.augment is original


def test_reference_plan_never_uses_scored_test_or_validation_sessions():
    records = catalogue()
    for fold in build_folds(records):
        plan = make_reference_plan(records, fold)
        assert_reference_safe(records, plan)
        assert plan.test == fold.calibration
        assert plan.fold.test == fold.test
        for mapping in (plan.train, plan.validation, plan.test):
            for ri in mapping.values():
                assert ri not in plan.fold.val and ri not in plan.fold.test
        assert set(plan.train.values()) <= set(fold.train)
        if fold.name.startswith("espectre_loeo"):
            assert plan.validation_reserved
            assert set(plan.validation_reserved) <= set(fold.val)
            assert not set(plan.validation_reserved) & set(plan.fold.val)
    plan = make_reference_plan(records, build_folds(records)[0])
    forbidden = next(i for i in plan.fold.val if records[i].label == 0)
    bad = replace(plan, test={records[forbidden].board_room: forbidden})
    with pytest.raises(ValueError, match="test/validation"):
        assert_reference_safe(records, bad)


def test_reference_shape_reads_only_the_exact_selected_calibration_windows():
    records = catalogue()
    plan = make_reference_plan(records, build_folds(records)[0])
    rng = np.random.default_rng(7)
    owners = np.repeat(np.arange(len(records)), 2)
    arrays = {"A": rng.normal(size=(len(owners), 50, 11)).astype(np.float32),
              "B": rng.normal(size=(len(owners), 200, 32)).astype(np.float32)}
    result, audit = reference_windows(records, plan, arrays, owners)
    for rep, width in (("A", 8), ("B", 32)):
        test = result[rep]["test"]
        for j, wi in enumerate(test["indices"]):
            ri = plan.test[records[owners[wi]].board_room]
            shape = arrays[rep][owners == ri, :, :width].mean(axis=(0, 1), dtype=np.float64).astype(np.float32)
            np.testing.assert_allclose(test["reference"][j, :, arrays[rep].shape[2]:], test["plain"][j, :, :width] - shape, atol=1e-6)
        assert audit[rep]["train"]["dropped_windows"] == 0
    changed = {k: v.copy() for k, v in arrays.items()}
    held_out = np.isin(owners, plan.fold.test + plan.fold.val)
    for values in changed.values():
        values[held_out] += 100
    altered, _ = reference_windows(records, plan, changed, owners)
    # Modifying scored sessions cannot alter ANY training feature or shape.
    for rep in ("A", "B"):
        np.testing.assert_array_equal(altered[rep]["train"]["reference"], result[rep]["train"]["reference"])


def test_binary_auc_ties_and_undefined_single_class():
    assert binary_auc([0, 0, 1, 1], [0.1, 0.2, 0.8, 0.9]) == 1
    assert binary_auc([0, 0, 1, 1], [0.9, 0.8, 0.2, 0.1]) == 0
    assert binary_auc([0, 1], [0.5, 0.5]) == 0.5
    assert binary_auc([1, 1], [0.2, 0.9]) is None
    with pytest.raises(ValueError, match="invalid"):
        binary_auc([0, 1], [0.2, float("nan")])


def test_negative_controls_are_session_grouped_and_not_occupancy(tmp_path):
    records = []
    for k in range(1, 10):
        for rx in ("RX1", "RX2"):
            records.append(record("buet", f"empty_{k:02}", f"empty-fold-{(k - 1) % 3 + 1}", receiver=rx))
    for subject in ("S01", "S02", "S03"):
        for activity in ("stand_center", "stand_txside", "stand_left", "stand_right", "stand_rxside"):
            for rx in ("RX1", "RX2"):
                records.append(record("buet", f"{subject}_{activity}", subject, 1, rx))
    entries = []
    for device in ("d1", "d2", "d3"):
        for day in ("2026-01-01", "2026-01-03"):
            filename = f"{device}-{day}.npz"
            records.append(replace(record("espectre", filename, "room", receiver=device, environment="room"), path=Path(filename)))
            entries.append({"filename": filename, "collected_at": day + "T10:00:00", "dataset_role": "train"})
    destination = tmp_path / "espectre/data"
    destination.mkdir(parents=True)
    (destination / "dataset_info.json").write_text(json.dumps({"files": {"empty": entries}}))
    controls = build_controls(records, tmp_path)
    assert [len(c.folds) for c in controls] == [8, 3, 3]
    for control in controls:
        tested = []
        for fold in control.folds:
            assert_disjoint(control.records, fold)
            tested.extend(fold.test)
            for partition in ("train", "val", "test"):
                indices = set(getattr(fold, partition))
                for i in indices:
                    assert {j for j, r in enumerate(records) if r.session == records[i].session} <= indices
        assert len(tested) == len(set(tested)) == len(control.labels)
    assert all(not records[i].session.endswith("empty_05") for i in controls[0].labels)
    m = measured(np.array([0, 1]), np.array([0, 1]), np.array([0, 1]), records, 2, np.array([0.1, 0.9]))
    assert m["overall"]["auc"] == 1
    assert m["overall"]["empty_false_presence_rate"] is None
    assert m["overall"]["static_recall"] is None


def test_primary_readme_annotation_is_safe_and_preserves_numbers(tmp_path):
    original = "# Benchmark\n\n| Split | Rep | Model | Macro-F1 | Empty FP | Static recall | Beats |\n|---|---|---|---|---|---|---|\n| buet | A | cnn | 0.123 | 0.456 | 0.789 | False |\n"
    original += "\n| Representation | Model | Macro-F1 |\n|---|---|---|\n| A | cnn | 0.111 |\n"
    original += "\n| Split | Model | B minus A F1 | Material |\n|---|---|---|---|\n| buet | cnn | 0.222 | True |\n"
    (tmp_path / "README.md").write_text(original)
    (tmp_path / "summary.json").write_text(json.dumps({"run_id": "primary", "status": "RUNNING"}))
    assert annotate_primary_readme(tmp_path, "primary").startswith("DEFERRED")
    assert (tmp_path / "README.md").read_text() == original
    (tmp_path / "summary.json").write_text(json.dumps({"run_id": "primary", "status": "COMPLETED; REVIEW PENDING"}))
    assert annotate_primary_readme(tmp_path, "primary").startswith("ANNOTATED")
    changed = (tmp_path / "README.md").read_text()
    for number in ("0.123", "0.456", "0.789", "0.111", "0.222"):
        assert number + " [CONFOUNDED]" in changed
    assert "not independently remeasure" in changed
    assert annotate_primary_readme(tmp_path, "primary") == "ALREADY ANNOTATED"


def test_experiment_entry_uses_train_val_only_and_resume_reuses_test_scores(tmp_path, monkeypatch):
    import time
    import training.wifi_har.experiments as runner
    records = [record("unit", f"session-{i}", ("train", "val", "test")[i // 3], i % 3) for i in range(9)]
    fold = Fold("unit-fold", [0, 1, 2], [3, 4, 5], [6, 7, 8], {}, [])
    owners = np.arange(9)
    values = np.arange(9 * 50 * 11, dtype=np.float32).reshape(9, 50, 11)
    labels = np.arange(9) % 3
    parts = runner.basic_parts(fold, values, owners)
    task = runner.Task("uplink", "unit-protocol", fold, "A", 5, 3, parts, labels, records, 10.0)
    calls = {"fit": 0, "test": 0}
    def fake_fit(kind, train_x, train_y, val_x, val_y, *args):
        calls["fit"] += 1
        np.testing.assert_array_equal(train_x.numpy(), values[:3])
        np.testing.assert_array_equal(val_x.numpy(), values[3:6])
        return object(), {"parameters": 1, "train_seconds": 0, "peak_process_rss_bytes": 1}
    def fake_logits(model, inputs):
        calls["test"] += 1
        np.testing.assert_array_equal(inputs.numpy(), values[6:])
        return np.eye(3, dtype=np.float32)
    class Primary:
        def heuristic(self, fold, indices):
            return np.array([0, 1, 2])
        def predictions(self, fold, kind, seed, indices):
            return np.array([0, 1, 2])
    monkeypatch.setattr(runner, "fit", fake_fit)
    monkeypatch.setattr(runner, "logits", fake_logits)
    monkeypatch.setattr(runner, "latency", lambda *_: {"measurements": 200, "median_ms": 0, "p95_ms": 0})
    summary, rows = {"split_audits": [], "skipped": []}, []
    runner.run_task(task, records, owners, Primary(), tmp_path, {}, True, False, time.monotonic() + 60, summary, rows, {})
    assert calls == {"fit": 2, "test": 2}  # quick logistic + CNN
    assert len(rows) == 2
    assert rows[0]["metrics"]["overall"]["empty_stride_hours"] == 10 / 3600
    assert rows[0]["comparisons"]["primary_A"]["common_windows"] == 3
    resumed = []
    runner.run_task(task, records, owners, Primary(), tmp_path, {}, True, True, time.monotonic() + 60, summary, resumed, {})
    assert calls == {"fit": 2, "test": 2}
    np.testing.assert_array_equal(resumed[0]["_indices"], [6, 7, 8])


def test_compaction_recomputes_every_numeric_leaf_and_enforces_bounds(tmp_path, monkeypatch):
    """Tiny synthetic archive only. Independently recompute every numeric path.

    Deliberately wrong redundant saved ratios test that confusion counts, not
    cached mean_sd/scalars/positive flags, drive the compact measurements.
    """
    import copy
    import hashlib
    import statistics as stats
    from training.wifi_har import compact

    ids = ["buet/empty_unit_01_RX1.npz", "buet/empty_unit_01_RX2.npz",
           "buet/static_presence_unit_sit_RX1.npz", "buet/motion_unit_walk_RX1.npz"]
    seed_ids = [17, 29]
    def bundle(kind, seed, classes=3):
        k = seed_ids.index(seed) if seed in seed_ids else 0
        if kind == "A":
            empties = [[1, 2, 0], [4, 3, 0]] if k == 0 else [[0, 3, 0], [4, 3, 0]]
            static, motion = [1, 4 + k, 1 - k], [0, 2 - k, 2 + k]
        elif kind == "B":
            empties = [[3, 0, 0], [7 - k, k, 0]]
            static, motion = [0, 6, 0], [0, 1 - k, 3 + k]
        else:
            empties = [[2, 1, 0], [5, 2, 0]]
            static, motion = [1, 3, 2], [0, 1, 3]
        matrices = []
        for i, row in enumerate([*empties, static, motion]):
            c = np.zeros((3, 3), dtype=int)
            c[0 if i < 2 else i - 1] = row
            if classes == 4:
                # Leave stand absent to check zero-denominator P/R conventions.
                expanded = np.zeros((4, 4), dtype=int)
                expanded[np.ix_([0, 1, 3], [0, 1, 3])] = c
                c = expanded
            matrices.append(c)
        return {"overall": {"confusion": sum(matrices).tolist(), "macro_f1": 999, "accuracy": 999,
                            "precision": [999] * classes, "recall": [999] * classes},
                "sessions": {name: {"confusion": c.tolist()} for name, c in zip(ids, matrices, strict=True)}}
    def control_bundle(seed):
        return {"overall": {"confusion": [[3, 1], [1, 3]], "auc": 0.8 if seed == 17 else 0.9,
                            "macro_f1": 999}, "sessions": {}}
    def subset(b):
        b = copy.deepcopy(b)
        del b["sessions"][ids[1]]
        b["overall"]["confusion"] = np.sum([v["confusion"] for v in b["sessions"].values()], axis=0).tolist()
        return b
    hashes = {"training/wifi_har/unit.py": "a" * 64}
    inv = {"counts": [{"dataset": "buet", "label": "empty", "group": "unit", "receiver": "RX1", "environment": "unit", "recordings": 1}],
           "excluded": [{"filename": "ignored.npz"}], "catalogue_hashes": {"unit.json": "b" * 64}}
    primary = {"task": "unit-primary", "run_id": "unit", "status": "COMPLETED", "quick": False,
               "config": {"epochs": 3}, "git_head": "unit-head", "wall_seconds": 12.5,
               "software": {"torch": "unit-version"}, "source_hashes": hashes,
               "onnx": {"max_abs_logit_diff": 1e-7}, "errors": [], "inventory": inv,
               "splits": [{"name": "buet_loso_S01", "train": [ids[0]], "val": [ids[2]], "test": ids,
                           "calibration_reserved": [], "calibration": {"unit-room": ids[0]}}],
               "duplicate_audits": [{"fold": "buet_loso_S01", "representation": "A", "identical_across_splits": [{"unit": True}]}],
               "aggregates": [], "results": []}
    for classes, model, reps, seeds in ((3, "heuristic", ("A", "B"), [0]), (3, "cnn", ("A", "B"), seed_ids), (4, "cnn", ("A", "B"), seed_ids)):
        for rep in reps:
            entries = [{"seed": seed, "all": subset(bundle("H", seed, classes)) if model == "heuristic" else bundle(rep, seed, classes),
                        "heuristic_matched": subset(bundle("H" if model == "heuristic" else rep, seed, classes))} for seed in seeds]
            primary["aggregates"].append({"split": "buet_loso", "representation": rep, "model": model, "classes": classes,
                                          "seeds": entries, "mean_sd": {"macro_f1": 999}})
            for i, seed in enumerate(seeds):
                primary["results"].append({"fold": "buet_loso_S01", "representation": rep, "model": model, "classes": classes,
                                            "seed": seed, "parameters": 10 + classes, "peak_process_rss_bytes": 200 + i,
                                            "latency": {"median_ms": 1 + 2 * i, "p95_ms": 2 + 2 * i}})
    part = {"candidate_windows": 100, "supported_windows": 80, "dropped_windows": 20, "dropped_recordings": [ids[2]],
            "references": {"room": ids[0]}, "reference_windows": {ids[0]: 9}}
    run = {"run_id": "unit-r2", "task": "unit-experiments", "status": "COMPLETED", "quick": False,
           "config": {"control_positive_auc": 0.65, "control_positive_macro_f1": 0.6}, "git_head": "unit-head",
           "wall_seconds": 4.5, "software": {"torch": "unit-version"}, "source_hashes": hashes, "errors": [], "skipped": [], "inventory": inv,
           "split_audits": [{"experiment": "reference", "fold": "buet_loso_S01", "representation": "A-ref",
                             "identical_windows_across_splits": [], "partitions": {"train": {"recordings": ids, "windows": 20, "class_support": [10, 6, 4]}}}],
           "coverage": [{"experiment": "drift", "control": "unit_date", "recordings": ids[:2], "class_names": ["early", "late"], "folds": 2},
                        {"experiment": "uplink", "paired_post_windows": 2, "recordings": [{"recording": ids[0], "posts": 3,
                          "delivered_report_counts": [21, 25, 25], "dropped_reports": 5, "dropped_lines": 6, "undelivered_tail_reports": 2,
                          "paired_25_report_posts": 2, "rejected_posts": 1}]},
                        {"experiment": "reference", "fold": "buet_loso_S01", "validation_reserved": [ids[0]],
                         "representations": {"A": {p: copy.deepcopy(part) for p in ("train", "val", "test")}}},
                        {"experiment": "reference", "fold": "buet_loso_S01", "representation": "A-ref", "heuristic_matched_test": 70}],
           "pooled": [], "results": []}
    for experiment, reps in (("drift", ("A", "B")), ("uplink", ("A", "A25", "A50m")), ("reference", ("A", "A-ref", "B", "B-ref"))):
        classes = 2 if experiment == "drift" else 3
        for rep in reps:
            entries = []
            for i, seed in enumerate(seed_ids):
                b = control_bundle(seed) if classes == 2 else bundle("B" if rep in ("B", "A-ref", "B-ref") else "A", seed)
                comparators = {}
                for name in ("primary_A", "heuristic", "lossy_heuristic"):
                    comparators[name] = ({"common_windows": 8, "control_model_on_common": b,
                                          "nonempty_decision_association_with_control_label_auc": 0.6 + 0.1 * i} if classes == 2 else
                                         {"common_windows": 20, "candidate": b, "baseline": bundle("H", seed)})
                entries.append({"seed": seed, "folds": 1, "test_window_ids_sha256": "unit-fingerprint", "metrics": b, "comparisons": comparators})
                run["results"].append({"experiment": experiment, "protocol": "unit_date" if classes == 2 else "buet_loso", "fold": "buet_loso_S01",
                                       "representation": rep, "model": "cnn", "classes": classes, "seed": seed, "parameters": 13,
                                       "peak_process_rss_bytes": 300 + i, "latency": {"median_ms": 1, "p95_ms": 2, "source_fit": "same-measurement"}})
            run["pooled"].append({"experiment": experiment, "protocol": "unit_date" if classes == 2 else "buet_loso", "representation": rep,
                                  "model": "cnn", "classes": classes, "seeds": entries, "above_chance_control": False})
    experiments = {"task": "unit-r2", "runs": {"unit-r2": run}}
    inputs, out = tmp_path / "inputs", tmp_path / "out"
    inputs.mkdir()
    p, e = inputs / "primary.json", inputs / "experiments.json"
    p.write_text(json.dumps(primary), encoding="utf-8")
    e.write_text(json.dumps(experiments), encoding="utf-8")
    original_bytes = {path: path.read_bytes() for path in (p, e)}
    reads, real_open = [], Path.open
    def tracked_open(path, mode="r", *args, **kwargs):
        if "r" in mode:
            reads.append(path)
        return real_open(path, mode, *args, **kwargs)
    with monkeypatch.context() as context:
        context.setattr(Path, "open", tracked_open)
        sizes = compact.compact_files(p, e, out)
    assert reads == [p, e]  # No CSI, catalogues, checkpoints, Markdown or third JSON.
    assert sizes["summary.json"]["bytes"] <= 300000
    assert sizes["experiments.json"]["bytes"] <= 500000
    assert sizes["README.md"]["lines"] <= 400 and sizes["EXPERIMENTS.md"]["lines"] <= 400
    for name, size in sizes.items():
        assert (out / name).stat().st_size == size["bytes"]
        assert len((out / name).read_text(encoding="utf-8").splitlines()) == size["lines"]
    documents = {"primary": json.loads((out / "summary.json").read_text(encoding="utf-8")),
                 "experiments": json.loads((out / "experiments.json").read_text(encoding="utf-8"))}
    # Independent NumPy oracle; never call compact's metric/statistic helpers.
    def ms(v):
        v = [x for x in v if x is not None]
        return [float(np.mean(v)), float(np.std(v, ddof=1)) if len(v) > 1 else None] if v else [None, None]
    def vs(v):
        pairs = [ms(column) for column in zip(*v, strict=True)]
        return [[x[0] for x in pairs], [x[1] for x in pairs]]
    def ratios(b, classes, stride, control):
        c = np.asarray(b["overall"]["confusion"])
        support, col, diag = c.sum(1), c.sum(0), np.diag(c)
        pr = np.divide(diag, col, out=np.zeros(classes), where=col != 0)
        re = np.divide(diag, support, out=np.zeros(classes), where=support != 0)
        f = np.divide(2 * pr * re, pr + re, out=np.zeros(classes), where=pr + re != 0)
        fp = (support[0] - diag[0]) / support[0] if support[0] else None
        return {"macro_f1": float(f.mean()), "accuracy": float(diag.sum() / c.sum()), "precision": pr.tolist(), "recall": re.tolist(),
                "empty_false_presence_rate": None if control else fp, "static_recall": float(re[1]) if classes == 3 and not control else None,
                "false_presence_per_hour": fp * 3600 / stride if fp is not None and not control else None,
                "auc": b["overall"].get("auc") if control else None}
    def oracle_pop(entries, classes, stride=2.5):
        control = classes == 2
        values = [ratios(b, classes, stride, control) for _, b in entries]
        result = {"seeds": [s for s, _ in entries], "confusion": np.sum([b["overall"]["confusion"] for _, b in entries], axis=0).tolist()}
        for key in ("macro_f1", "accuracy", "empty_false_presence_rate", "static_recall", "false_presence_per_hour"):
            result[key] = ms([v[key] for v in values])
        for key in ("precision", "recall"):
            result[key] = vs([v[key] for v in values])
        if control:
            result["auc"] = ms([v["auc"] for v in values])
        else:
            result["empty_sessions"] = {"recordings": {"scored": [], "majority_nonempty": []}, "physical": {"scored": [], "majority_nonempty": []}}
            for _, b in entries:
                empty_rows = [np.asarray(b["sessions"][name]["confusion"])[0] for name in ids[:2] if name in b["sessions"]]
                result["empty_sessions"]["recordings"]["scored"].append(len(empty_rows))
                result["empty_sessions"]["recordings"]["majority_nonempty"].append(sum(int(c[1:].sum() * 2 > c.sum()) for c in empty_rows))
                result["empty_sessions"]["physical"]["scored"].append(1)
                result["empty_sessions"]["physical"]["majority_nonempty"].append(int(sum(c[1:].sum() for c in empty_rows) * 2 > sum(c.sum() for c in empty_rows)))
        return result
    # Track verified numeric PATHS, so a new unchecked numerical output fails
    # this test, rather than accepting a coincidentally equal number elsewhere.
    def numeric_paths(value, path=()):
        if isinstance(value, bool):
            return set()
        if isinstance(value, (int, float)):
            return {path}
        if isinstance(value, dict):
            return set().union(*(numeric_paths(v, path + (k,)) for k, v in value.items())) if value else set()
        if isinstance(value, list):
            return set().union(*(numeric_paths(v, path + (i,)) for i, v in enumerate(value))) if value else set()
        return set()
    checked = set()
    def check(path, expected):
        actual = documents
        for key in path:
            actual = actual[key]
        def compare(a, b):
            if isinstance(b, dict):
                assert a.keys() == b.keys()
                for k in b:
                    compare(a[k], b[k])
            elif isinstance(b, list):
                assert len(a) == len(b)
                for aa, bb in zip(a, b, strict=True):
                    compare(aa, bb)
            elif isinstance(b, (int, float)) and not isinstance(b, bool):
                assert a == pytest.approx(b, abs=1e-13)
            else:
                assert a == b
        compare(actual, expected)
        checked.update(numeric_paths(expected, path))
    def check_metadata(path, source):
        meta = {k: source[k] for k in ("task", "run_id", "status", "quick", "config", "git_head", "git_branch", "wall_seconds", "software", "source_hashes", "onnx", "errors") if k in source}
        meta.update(training_fits=sum(r["model"] != "heuristic" for r in source["results"]), heuristic_evaluations=sum(r["model"] == "heuristic" for r in source["results"]))
        check(path + ("metadata",), meta)
        check(path + ("inventory",), {"counts": inv["counts"], "excluded_count": len(inv["excluded"]), "catalogue_hashes": inv["catalogue_hashes"]})
    def check_resources(path, fits):
        timing = []
        seen = set()
        for i, f in enumerate(fits):
            key = f["latency"].get("source_fit", i)
            if key not in seen:
                timing.append(f["latency"])
                seen.add(key)
        check(path, {"evaluations": len(fits), "parameters": [min(f["parameters"] for f in fits), max(f["parameters"] for f in fits)],
                     "peak_rss_bytes": max(f["peak_process_rss_bytes"] for f in fits), "latency_ms": {
                         "median_ms": stats.median(t["median_ms"] for t in timing), "p95_upper_ms": max(t["p95_ms"] for t in timing), "profiles": len(timing)}})
    check_metadata(("primary",), primary)
    check_metadata(("experiments", "runs", "unit-r2"), run)
    check(("primary", "splits"), [{"fold": "buet_loso_S01", "counts": {
        "train": {"empty": 1, "static_presence": 0, "motion": 0}, "val": {"empty": 0, "static_presence": 1, "motion": 0},
        "test": {"empty": 2, "static_presence": 1, "motion": 1}, "calibration_reserved": {"empty": 0, "static_presence": 0, "motion": 0},
        "calibration": {"empty": 1, "static_presence": 0, "motion": 0}}}])
    check(("primary", "duplicate_audits"), [{"fold": "buet_loso_S01", "representation": "A", "identical_across_splits": 1}])
    for i, row in enumerate(primary["aggregates"]):
        path = ("primary", "aggregates", i)
        expected = oracle_pop([(s["seed"], s["all"]) for s in row["seeds"]], row["classes"])
        check(path + ("classes",), row["classes"])
        check(path + ("all",), expected)
        expected_match = oracle_pop([(s["seed"], s["heuristic_matched"]) for s in row["seeds"]], row["classes"])
        check(path + ("heuristic_matched",), {"same_as": "all"} if expected == expected_match else expected_match)
        check_resources(path + ("resources",), [f for f in primary["results"] if all(f[k] == row[k] for k in ("model", "representation", "classes"))])
    for i, row in enumerate(documents["primary"]["paired_B_A"]):
        classes = row["classes"]
        a = next(r for r in primary["aggregates"] if r["model"] == row["model"] and r["representation"] == "A" and r["classes"] == classes)
        b = next(r for r in primary["aggregates"] if r["model"] == row["model"] and r["representation"] == "B" and r["classes"] == classes)
        values = []
        for sa, sb in zip(a["seeds"], b["seeds"], strict=True):
            ra, rb = ratios(sa["all"], classes, 2.5, False), ratios(sb["all"], classes, 2.5, False)
            values.append([rb[k] - ra[k] if ra[k] is not None else None for k in ("macro_f1", "empty_false_presence_rate", "static_recall")])
        check(("primary", "paired_B_A", i), {"split": "buet_loso", "model": "cnn", "classes": classes, "paired_seeds": 2, "delta": vs(values)})
    root = ("experiments", "runs", "unit-r2")
    check(root + ("split_counts",), [{"experiment": "reference", "fold": "buet_loso_S01", "representation": "A-ref", "duplicate_count": 0,
                                      "partitions": {"train": {"recordings": {"empty": 2, "static_presence": 1, "motion": 1}, "windows": 20, "class_support": [10, 6, 4]}}}])
    q = {"recordings": 1, "posts": 3, "delivered_per_post_histogram": {"21": 1, "25": 2}, "dropped_reports": 5,
         "dropped_lines": 6, "undelivered_tail_reports": 2, "paired_windows": 2, "rejected_posts": 1, "delivered_reports": 21 + 25 * 2}
    ref_parts = {p: {"candidate_windows": 100, "supported_windows": 80, "dropped_windows": 20,
                     "dropped_recordings": 1, "reference_recordings": 1, "reference_windows": 9} for p in ("train", "val", "test")}
    ref_parts["test"]["heuristic_matched_windows"] = 70
    check(root + ("coverage",), {"drift": [{"control": "unit_date", "recordings": 2, "class_names": ["early", "late"], "folds": 2}],
                                "queue": {"all": q, "buet": q}, "reference": [{"fold": "buet_loso_S01", "validation_reserved": {
                                    "empty": 1, "static_presence": 0, "motion": 0}, "representations": {"A": ref_parts}}]})
    for i, row in enumerate(run["pooled"]):
        path = root + ("aggregates", i)
        classes, stride = row["classes"], 10 if row["experiment"] == "uplink" else 2.5
        check(path + ("classes",), classes)
        check(path + ("all",), oracle_pop([(s["seed"], s["metrics"]) for s in row["seeds"]], classes, stride))
        check(path + ("heuristic_matched",), {"same_as": "all"})
        check_resources(path + ("resources",), [f for f in run["results"] if all(f[k] == row[k] for k in ("experiment", "protocol", "representation", "model", "classes"))])
        if classes == 2:
            assert documents["experiments"]["runs"]["unit-r2"]["aggregates"][i]["control_positive"] is True
        for name in ("primary_A", "heuristic", "lossy_heuristic"):
            comps = [s["comparisons"][name] for s in row["seeds"]]
            if classes == 2:
                expected = {"windows": [8, 8], "association_auc": ms([0.6, 0.7]), "status": "different label semantics; nonempty-decision drift association only"}
            else:
                cv = [ratios(c["candidate"], classes, stride, False) for c in comps]
                bv = [ratios(c["baseline"], classes, stride, False) for c in comps]
                fields = ("macro_f1", "empty_false_presence_rate", "static_recall")
                expected = {"windows": [20, 20], "candidate": vs([[c[k] for k in fields] for c in cv])[0],
                            "baseline": vs([[b[k] for k in fields] for b in bv])[0],
                            "delta": vs([[c[k] - b[k] for k in fields] for c, b in zip(cv, bv, strict=True)]),
                            "wins": [int(sum(c[fields[1]] < b[fields[1]] and c[fields[2]] > b[fields[2]] for c, b in zip(cv, bv, strict=True))), 2]}
            check(path + ("comparisons", name), expected)
    for i, row in enumerate(documents["experiments"]["runs"]["unit-r2"]["paired_deltas"]):
        candidate = next(r for r in run["pooled"] if all(r[k] == row[k] for k in ("experiment", "protocol", "representation", "model")))
        baseline = next(r for r in run["pooled"] if r["experiment"] == row["experiment"] and r["representation"] == row["baseline"])
        stride = 10 if row["experiment"] == "uplink" else 2.5
        values = []
        for a, b in zip(candidate["seeds"], baseline["seeds"], strict=True):
            c, d = ratios(a["metrics"], 3, stride, False), ratios(b["metrics"], 3, stride, False)
            values.append([c[k] - d[k] for k in ("macro_f1", "empty_false_presence_rate", "static_recall")])
        check(root + ("paired_deltas", i), {"experiment": row["experiment"], "protocol": "buet_loso", "representation": row["representation"],
                                           "baseline": row["baseline"], "model": "cnn", "classes": 3, "paired_seeds": 2, "delta": vs(values)})
    assert numeric_paths(documents) == checked  # Every numerical JSON leaf was checked by path.
    for document in documents.values():
        assert document["inputs"] == {"primary_json_sha256": hashlib.sha256(original_bytes[p]).hexdigest(),
                                      "experiments_json_sha256": hashlib.sha256(original_bytes[e]).hexdigest()}
    # Majority receiver counts differ from physically grouped BUET counts;
    # the first physical seed is an exact 50% tie, hence not a majority error.
    counts = documents["primary"]["aggregates"][2]["all"]["empty_sessions"]
    assert counts["recordings"]["majority_nonempty"] == [1, 1]
    assert counts["physical"]["majority_nonempty"] == [0, 1]
    assert documents["primary"]["aggregates"][2]["beats_heuristic_both"] is False
    assert documents["primary"]["aggregates"][3]["beats_heuristic_both"] is True
    for name in ("README.md", "EXPERIMENTS.md"):
        text = (out / name).read_text(encoding="utf-8")
        assert "## Answers" in text and "CONFOUNDED" in text
        assert "no weights or derived models may ship" in text and "not the owner's ESP32-C6 site" in text
    before = {name: (out / name).read_bytes() for name in sizes}
    with monkeypatch.context() as context:
        context.setattr(compact, "PRIMARY_BYTES", 1)
        with pytest.raises(ValueError, match="no outputs replaced"):
            compact.compact_files(p, e, out)
    with monkeypatch.context() as context:
        context.setattr(compact, "EXPERIMENT_BYTES", 1)
        with pytest.raises(ValueError, match="no outputs replaced"):
            compact.compact_files(p, e, out)
    with monkeypatch.context() as context:
        context.setattr(compact, "MARKDOWN_LINES", 1)
        with pytest.raises(ValueError, match="no outputs replaced"):
            compact.compact_files(p, e, out)
    with pytest.raises(ValueError, match="immutable"):
        compact.compact_files(p, e, inputs)
    assert all((out / name).read_bytes() == value for name, value in before.items())
    assert all(path.read_bytes() == value for path, value in original_bytes.items())
