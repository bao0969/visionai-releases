"""Synthetic fixtures ONLY; these tests are never real-site evidence."""
import hashlib
import json

import numpy as np
import pytest

from training.wifi_har.data import normalize_window
from training.wifi_har.site_trial import (
    CLASSES, MAX_BYTES, TRAINING, Window, _fit_predict, _window_starts, evaluate_trials, heuristic_metrics,
    load_trial, main, model_metrics, trial_folds, trial_inventory, write_outputs,
)

BASE = 1_800_000_000_000


def packet(t, seq=None, boot=7):
    value = {"type": "csi_features", "protocolVersion": 1, "seq": t // 200 if seq is None else seq,
             "timeMs": t, "csiPackets": 100, "windowPackets": 10, "dropped": 0,
             "rssi": -50, "channel": 6, "csiLen": 128, "amplitude": [10 + i for i in range(8)],
             "jitter": 0.03, "jitterSlow": 0.07}
    if boot is not None:
        value["boot"] = boot
    return value


def fixture(duration=60000, marks=None, boot=7, offset=BASE, post_reports=20):
    reports = [packet(t, boot=boot) for t in range(0, duration + 1, 200)]
    batches = []
    for i in range(0, len(reports), post_reports):
        block = reports[i:i + post_reports]
        batches.append({"id": len(batches), "receivedAt": offset + block[-1]["timeMs"],
                        "lines": [json.dumps(r) for r in block]})
    return {"version": 1, "device": "synthetic-only", "truthSource": "operator", "startedAt": BASE,
            "endedAt": BASE + duration, "marks": [{"at": BASE + t, "truth": c}
                                                   for t, c in (marks or [(0, "background")])],
            "observations": [], "batches": batches}


def save(tmp_path, data=None, name="trial.json"):
    path = tmp_path / name
    path.write_text(json.dumps(fixture() if data is None else data), encoding="utf-8")
    return path


def observation(t, state="PRESENCE", calibrated=True):
    return {"updatedAt": BASE + t + 1000, "sensedAt": BASE + t, "state": state,
            "presence": state != "NO PRESENCE", "motion": 0, "calibrated": calibrated,
            "emptyReferenceAt": None}


def test_retried_post_deduplicated_and_hash_is_file_bytes(tmp_path):
    data = fixture()
    data["batches"].append({**data["batches"][4], "id": 999, "receivedAt": BASE + 61000})
    path = save(tmp_path, data)
    trial = load_trial(path)
    assert trial.id == hashlib.sha256(path.read_bytes()).hexdigest()
    assert len(trial.reports) == 301
    assert trial.duplicates == 20
    assert len({(r["boot"], r["packet"]["seq"], r["packet"]["timeMs"]) for r in trial.reports}) == 301
    assert all(w.post != len(data["batches"]) - 1 for w in trial.views["A25"])
    assert trial_inventory(trial)["coverage"] == 1


def test_offset_uses_all_packets_per_boot_and_minimum_latency(tmp_path):
    data = fixture(duration=100000)
    data["batches"] = [
        {"id": 1, "receivedAt": BASE + 12500, "lines": [json.dumps(packet(10000, seq=1, boot=10))]},
        {"id": 2, "receivedAt": BASE + 81000, "lines": [json.dumps(packet(1000, seq=1, boot=20))]},
        {"id": 3, "receivedAt": BASE + 13000, "lines": [json.dumps({"type": "status", "protocolVersion": 1,
         "seq": 2, "timeMs": 12000, "boot": 10, "wifi": "connected", "rssi": -50, "channel": 6,
         "csiEnabled": True, "firmwareVersion": "0.6.2", "csiPackets": 100, "dropped": 0})]},
        {"id": 4, "receivedAt": BASE + 85000, "lines": [json.dumps(packet(1000, seq=1, boot=20))]},
    ]
    trial = load_trial(save(tmp_path, data))
    assert trial.offsets == {10: BASE + 1000, 20: BASE + 80000}
    assert [r["at"] for r in trial.reports] == [BASE + 11000, BASE + 81000]
    assert trial.duplicates == 1


def test_identical_seq_uptime_with_different_boots_are_not_duplicates(tmp_path):
    data = fixture(duration=60000)
    data["batches"] = [{"id": i, "receivedAt": BASE + 20000 + 20000 * i,
                        "lines": [json.dumps(packet(10000, seq=1, boot=i))]} for i in (0, 1)]
    trial = load_trial(save(tmp_path, data))
    assert trial.duplicates == 0
    assert len(trial.reports) == 2


def test_transition_guard_still_hold_unknown_and_empty(tmp_path):
    data = fixture(duration=240000, marks=[(0, "background"), (30000, "walking"), (60000, "still"),
                                         (200000, "unknown"), (215000, "empty")])
    trial = load_trial(save(tmp_path, data))
    for at in (0, 9999, 30000, 39999, 60000, 189999, 200000, 214999, 215000, 224999):
        assert trial.label_at(BASE + at) is None
    for at, label in ((10000, "background"), (40000, "walking"), (190000, "still"), (225000, "empty")):
        assert trial.label_at(BASE + at)[1] == label
    assert trial.label_at(BASE - 1) is None
    assert trial.label_at(BASE + 240001) is None
    assert all(w.label != "unknown" for ws in trial.views.values() for w in ws)
    assert all(r["at"] >= BASE + 190000 for r in trial.reports if r["label"] == "still")


def test_background_is_never_empty_and_legacy_single_boot_supported(tmp_path):
    trial = load_trial(save(tmp_path, fixture(boot=None)))
    assert {w.label for ws in trial.views.values() for w in ws} == {"background"}
    inventory = trial_inventory(trial)
    assert inventory["classes_present"] == ["background"]
    assert inventory["by_label"]["empty"]["seconds"] == 0
    assert inventory["missing_boot_id"]


def test_ambiguous_legacy_reboot_rejected(tmp_path):
    data = fixture(boot=None)
    data["batches"].append({"id": 999, "receivedAt": BASE + 61000,
                            "lines": [json.dumps(packet(1000, seq=1, boot=None))]})
    with pytest.raises(ValueError, match="legacy reboot"):
        load_trial(save(tmp_path, data))


def test_windows_stay_in_segment_boot_and_normalize_only_their_reports(tmp_path):
    trial = load_trial(save(tmp_path, fixture(duration=120000,
                         marks=[(0, "background"), (30000, "walking"), (60000, "background")])))
    assert trial.views["A"] and trial.views["A25"]
    for view, windows in trial.views.items():
        for w in windows:
            assert w.label in CLASSES
            assert trial.label_at(w.start_ms) == (w.segment, w.label)
            assert trial.label_at(w.end_ms - 1) == (w.segment, w.label)
            rows = [r for r in trial.reports if w.start_ms <= r["at"] < w.end_ms]
            assert len({r["boot"] for r in rows}) == 1
            assert {r["segment"] for r in rows} == {w.segment}
            # Observed time in the 10 s window: the first report may start up to one report after the grid.
            assert abs(w.coverage - w.valid_reports / 50) <= 200 / 10000 + 1e-9
            if view == "A":
                assert w.x.shape == (50, 11)
    first = trial.views["A"][0]
    rows = [r for r in trial.reports if r["at"] >= first.start_ms][:50]
    raw = np.asarray([[*np.log1p(r["packet"]["amplitude"]), 0.03, 0.07, 1] for r in rows], np.float32)
    np.testing.assert_array_equal(first.x, normalize_window(raw, 8))
    assert all((w.start_ms - BASE - 5000) % 2500 == 0 for w in trial.views["A"])


def test_gaps_and_post_boundary_are_not_bridged(tmp_path):
    data = fixture()
    # A 5 s outage prevents any report window spanning it, even with labels unchanged.
    for b in data["batches"]:
        b["lines"] = [line for line in b["lines"] if not 25000 <= json.loads(line)["timeMs"] < 30000]
    trial = load_trial(save(tmp_path, data))
    assert trial_inventory(trial)["longest_gap_ms"] == 5200
    assert trial_inventory(trial)["coverage"] < 1
    assert all(not (w.start_ms < BASE + 25000 and w.end_ms > BASE + 30000) for w in trial.views["A"])
    for w in trial.views["A25"]:
        assert all(r["post"] == w.post for r in trial.reports if w.start_ms <= r["at"] < w.end_ms)


def test_large_uptime_gap_does_not_allocate_a_dense_clock_grid():
    times = np.r_[np.arange(0, 20000, 200), np.arange(10**12, 10**12 + 20000, 200)]
    starts = list(_window_starts(times, 0))
    assert starts and len(starts) < len(times)
    assert all(at < 20000 or at >= 10**12 for at in starts)


def test_short_full_rate_posts_have_explicit_mask_and_no_repeated_windows(tmp_path):
    trial = load_trial(save(tmp_path))
    windows = trial.views["A25"]
    assert windows and any(w.valid_reports == 20 for w in windows)
    assert len({w.post for w in windows}) == len(windows)
    metadata = write_outputs([trial], tmp_path / "out")
    assert len(metadata["A25"]) == len(windows)
    with np.load(tmp_path / "out/A25.npz", allow_pickle=False) as z:
        np.testing.assert_array_equal(z["mask"].sum(1), z["valid_reports"])
        assert np.all(z["x"][~z["mask"]] == 0)
        assert np.all(z["label"] == "background")


def test_windows_do_not_bridge_boots_with_the_same_truth(tmp_path):
    data = fixture(duration=100000)
    for batch in data["batches"]:
        lines = []
        for line in batch["lines"]:
            p = json.loads(line)
            if p["timeMs"] >= 50000:
                p["timeMs"] -= 45000
                p["seq"] = p["timeMs"] // 200
                p["boot"] = 8
            lines.append(json.dumps(p))
        batch["lines"] = lines
    trial = load_trial(save(tmp_path, data))
    assert len(trial.offsets) == 2
    for windows in trial.views.values():
        assert windows
        for w in windows:
            assert len({r["boot"] for r in trial.reports if w.start_ms <= r["at"] < w.end_ms}) == 1


@pytest.mark.parametrize("kind", ["logistic", "cnn"])
def test_t1_models_support_site_classes_and_ignore_storage_padding(monkeypatch, kind):
    monkeypatch.setitem(TRAINING, f"{kind}_epochs", 1)
    rng = np.random.default_rng(17)
    classes = ("background", "walking", "still", "empty")
    train = [Window("train", i, c, 0, 5000, 0.5, rng.normal(size=(25, 11)).astype(np.float32), 20 + i)
             for i, c in enumerate(classes)]
    test = [Window("test", 0, "background", 0, 5000, 0.4, rng.normal(size=(25, 11)).astype(np.float32), 20)]
    first = _fit_predict(kind, train, test, classes)
    for w in [*train, *test]:
        w.x[w.valid_reports:] = np.nan
    second = _fit_predict(kind, train, test, classes)
    assert first.shape == (1, 4) and np.isfinite(first).all()
    np.testing.assert_allclose(first.sum(1), 1, atol=1e-6)
    np.testing.assert_allclose(first, second, atol=1e-6)


def test_abab_and_descriptive_feature_summary(tmp_path):
    data = fixture(duration=420000, marks=[(0, "background"), (60000, "still"),
                                          (240000, "background"), (300000, "still")])
    result = trial_inventory(load_trial(save(tmp_path, data)))
    for label in ("background", "still"):
        assert result["abab"][label]["two_non_adjacent_segments"]
        assert not result["abab"][label]["time_confounded"]
    assert result["abab"]["empty"]["time_confounded"]
    first = result["segments"][0]
    assert first["mean_jitter"] == pytest.approx(0.03)
    assert first["mean_jitterSlow"] == pytest.approx(0.07)
    assert first["amplitude_shape_distance_to_first_background"] == pytest.approx(0)
    assert result["segments"][-1]["eligible_reports"] == 0  # Still hold exceeds segment length.


def test_leave_one_trial_out_is_disjoint_and_models_never_read_test_training(tmp_path):
    trials = []
    for i in range(3):
        data = fixture(marks=[(0, "background"), (30000, "walking")])
        data["device"] += str(i)
        trials.append(load_trial(save(tmp_path, data, f"trial-{i}.json")))
    seen = []

    def predictor(kind, train, test, classes):
        assert {w.trial_id for w in train}.isdisjoint({w.trial_id for w in test})
        assert len({w.trial_id for w in test}) == 1
        assert len({w.trial_id for w in train}) == 2
        seen.append(kind)
        return np.ones((len(test), len(classes))) / len(classes)

    folds = trial_folds(trials)
    assert len(folds) == 3
    assert all(f["test"] not in f["train"] for f in folds)
    results = evaluate_trials(trials, predictor=predictor)
    assert len(results) == 3 and len(seen) == 12  # 3 trials x 2 views x 2 models.
    with pytest.raises(ValueError, match="duplicate trial hash"):
        trial_folds([trials[0], trials[0]])


def test_missing_training_class_is_explicitly_unscorable(tmp_path):
    first = load_trial(save(tmp_path))
    second = load_trial(save(tmp_path, fixture(marks=[(0, "walking")]), "second.json"))
    results = evaluate_trials([first, second], predictor=lambda *_: pytest.fail("must skip"))
    assert all("skipped" in m for f in results for m in f["models"])


def test_heuristic_uses_sensed_at_and_cannot_claim_background_still_recall(tmp_path):
    data = fixture(duration=240000, marks=[(0, "background"), (30000, "walking"), (60000, "still"),
                                         (200000, "unknown"), (215000, "empty")])
    data["observations"] = [observation(10000), observation(10000), observation(40000, "HIGH MOTION"),
                            observation(100000), observation(190000), observation(210000),
                            observation(225000, "NO PRESENCE"), observation(230000, "SIGNAL LOST"),
                            observation(235000, calibrated=False)]
    result = heuristic_metrics(load_trial(save(tmp_path, data)))
    assert result["samples"] == 4
    assert result["matrix"] == [[0, 1, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]
    assert result["per_class_recall"] == {"background": None, "walking": 1, "still": None, "empty": 1}
    assert result["background_vs_still_auc"] is None


def test_model_metrics_auc_and_absent_classes_are_not_zero_recall():
    result = model_metrics(["background", "still"], ["background", "still"], [0.2, 0.9])
    assert result["background_vs_still_auc"] == 1
    assert result["per_class_recall"]["walking"] is None
    assert result["matrix"] == [[1, 0, 0, 0], [0, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 0]]


def test_single_trial_cli_is_descriptive_only(tmp_path, capsys):
    path = save(tmp_path)
    main([str(path), "--out", str(tmp_path / "out")])
    output = capsys.readouterr().out
    result = json.loads((tmp_path / "out/report.json").read_text(encoding="utf-8"))
    assert "No train/test evaluation is possible" in output
    assert result["evaluation"] == []
    assert "accuracy" not in result["inventory"][0]
    assert (tmp_path / "out/A.npz").exists()


def test_file_cap_rejected_before_json_decoding(tmp_path):
    path = tmp_path / "large.json"
    path.write_bytes(b" " * (MAX_BYTES + 1))
    with pytest.raises(ValueError, match="8 MiB"):
        load_trial(path)


@pytest.mark.parametrize("value", ["{broken", "[]", "null", '{"version": NaN}'])
def test_malformed_json_rejected(tmp_path, value):
    path = tmp_path / "bad.json"
    path.write_text(value, encoding="utf-8")
    with pytest.raises(ValueError):
        load_trial(path)


@pytest.mark.parametrize("change", [
    {"endedAt": None}, {"version": True}, {"truthSource": "model"}, {"device": ""},
    {"marks": [{"at": BASE, "truth": "static_presence"}]}, {"batches": [{}]},
    {"observations": [{"state": "PRESENCE"}]},
])
def test_malformed_shapes_rejected(tmp_path, change):
    data = fixture()
    data.update(change)
    with pytest.raises(ValueError):
        load_trial(save(tmp_path, data))


@pytest.mark.parametrize("change", [{"amplitude": [1] * 4}, {"jitter": -1}, {"boot": True},
                                     {"timeMs": -1}, {"seq": 1.5}])
def test_invalid_csi_rejected(tmp_path, change):
    data = fixture()
    p = packet(10000)
    p.update(change)
    data["batches"][0]["lines"][0] = json.dumps(p)
    with pytest.raises(ValueError, match="protocol line"):
        load_trial(save(tmp_path, data))
