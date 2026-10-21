"""Synthetic fixtures ONLY. Passing these tests is never capture/site evidence."""
import json
from collections import Counter
import shutil
import subprocess

import numpy as np
import pytest

from training.wifi_har import desk_sessions as desk
from training.wifi_har.data import normalize_window

BASE = 1_800_000_000_000 // desk.BLOCK_MS * desk.BLOCK_MS


def packet(t, seq=None, **changes):
    result = {"type": "csi_features", "protocolVersion": 1, "seq": t // 200 if seq is None else seq,
              "timeMs": t, "csiPackets": 100, "windowPackets": 10, "dropped": 0,
              "rssi": -50, "channel": 6, "csiLen": 128, "amplitude": list(range(10, 18)),
              "jitter": 0.03, "jitterSlow": 0.07}
    return {**result, **changes}


def fixture(tmp_path, duration=300000, label_function=None, packets=None, samples=None):
    label_function = label_function or (lambda _: (0, False))
    if samples is None:
        samples = [{"host": BASE + t, "idleMs": label_function(t)[0], "locked": label_function(t)[1]}
                   for t in range(0, duration + 1, 1000)]
    if packets is None:
        packets = [{"host": BASE + t + 3, "line": json.dumps(packet(t))} for t in range(0, duration + 1, 200)]
    tmp_path.mkdir(parents=True, exist_ok=True)
    for prefix, rows in (("serial", packets), ("desk", samples)):
        (tmp_path / f"{prefix}-synthetic.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    return tmp_path


@pytest.mark.parametrize("idle,locked,label", [
    (0, False, "desk_present"), (119999, False, "desk_present"),
    (120000, False, "ambiguous"), (599999, False, "ambiguous"),
    (600000, False, "idle_long"), (0, True, "locked_away"), (600000, True, "locked_away"),
])
def test_label_rules(idle, locked, label):
    assert desk.desk_label({"idleMs": idle, "locked": locked}) == label


def test_configurable_present_threshold_preserves_long_idle_and_lock_classes():
    assert desk.desk_label({"idleMs": 29999, "locked": False}, 30) == "desk_present"
    assert desk.desk_label({"idleMs": 30000, "locked": False}, 30) == "ambiguous"
    assert desk.desk_label({"idleMs": 600000, "locked": False}, 600) == "idle_long"
    assert desk.desk_label({"idleMs": 0, "locked": True}, 600) == "locked_away"


def test_present_going_stale_is_not_an_arrival_transition(tmp_path):
    capture = desk.load_capture(fixture(tmp_path, label_function=lambda t: (0 if t % 60000 < 40000 else 120000, False)))
    assert desk.label_at(capture.segments, BASE + 40000)[1:] == ("ambiguous", False)
    assert desk.label_at(capture.segments, BASE + 60000)[1:] == ("desk_present", True)
    assert desk.label_at(capture.segments, BASE + 120000)[1:] == ("desk_present", True)
    assert any(w.start_ms == BASE + 60003 for w in capture.windows)
    assert all(s.eligible_ms == s.start_ms for s in capture.segments if s.label == "desk_present" and s.start_ms > BASE)


def test_brief_stale_interval_carries_existing_arrival_deadline(tmp_path):
    capture = desk.load_capture(fixture(tmp_path, label_function=lambda t: (120000 if 10000 <= t < 20000 else 0, False)))
    assert desk.label_at(capture.segments, BASE + 20000)[1:] == ("desk_present", False)
    assert desk.label_at(capture.segments, BASE + 29999)[1:] == ("desk_present", False)
    assert desk.label_at(capture.segments, BASE + 30000)[1:] == ("desk_present", True)


@pytest.mark.parametrize("previous", ["locked_away", "idle_long", "unlabelled"])
@pytest.mark.parametrize("bridge_ambiguous", [False, True])
def test_arrival_guard_after_departure_or_missing_data(tmp_path, previous, bridge_ambiguous):
    def labels(t):
        if t >= 200000:
            return 0, False
        if bridge_ambiguous and t >= 190000:
            return 120000, False
        return (0, True) if previous == "locked_away" else (600000, False)

    samples = [{"host": BASE + t, "idleMs": labels(t)[0], "locked": labels(t)[1]}
               for t in range(0, 280001, 1000) if previous != "unlabelled" or t >= (190000 if bridge_ambiguous else 200000)]
    capture = desk.load_capture(fixture(tmp_path, duration=280000, samples=samples))
    assert desk.label_at(capture.segments, BASE + 200000)[1:] == ("desk_present", False)
    assert desk.label_at(capture.segments, BASE + 229999)[1:] == ("desk_present", False)
    assert desk.label_at(capture.segments, BASE + 230000)[1:] == ("desk_present", True)


def test_nearest_earlier_sample_exact_age_limit_and_stale_guard_restart():
    samples = [{"host": BASE + t, "idleMs": 0, "locked": False} for t in (0, 1000, 2000, 10000)]
    segments = desk.desk_segments(samples, BASE - 100, BASE + 15000)
    assert desk.label_at(segments, BASE - 1)[1:] == ("unlabelled", False)
    assert desk.label_at(segments, BASE + 5000)[1] == "desk_present"  # age exactly 3000
    assert desk.label_at(segments, BASE + 5001)[1:] == ("unlabelled", False)
    assert desk.label_at(segments, BASE + 9999)[1] == "unlabelled"
    assert desk.label_at(segments, BASE + 10000)[1:] == ("desk_present", False)
    assert desk.label_at(segments, BASE + 10000)[0] != desk.label_at(segments, BASE)[0]


def test_physical_guards_on_capture_start_and_lock(tmp_path):
    def labels(t):
        return (0, False) if t < 90000 else (120000, False) if t < 100000 else (0, True)
    capture = desk.load_capture(fixture(tmp_path, label_function=labels))
    for t, label, eligible in ((29999, "desk_present", False), (30000, "desk_present", True),
                               (90000, "ambiguous", False), (99999, "ambiguous", False),
                               (100000, "locked_away", False), (219999, "locked_away", False), (220000, "locked_away", True)):
        assert desk.label_at(capture.segments, BASE + t)[1:] == (label, eligible)
    assert {r["label"] for r in capture.reports if r["eligible"]} == set(desk.CLASSES)
    assert all(w.label != "ambiguous" for w in capture.windows)
    inv = desk.inventory(capture)
    assert inv["raw_label_reports"]["ambiguous"] > 0
    assert inv["excluded_reports"]["physical_guard"] > 0


def test_boot_reboot_split_and_pair_reuse_with_no_boot_id(tmp_path):
    rows = []
    for t in range(0, 300001, 200):
        uptime = t if t < 150000 else t - 150000
        rows.append({"host": BASE + t + 3, "line": json.dumps(packet(uptime))})
    capture = desk.load_capture(fixture(tmp_path, packets=rows))
    assert capture.diagnostics["reboots"] == 1
    assert capture.offsets == {0: BASE + 3, 1: BASE + 150003}
    assert len(capture.reports) == len(rows)
    assert {w.boot for w in capture.windows} == {0, 1}
    times = np.array([r["at"] for r in capture.reports])
    for w in capture.windows:
        i = int(np.searchsorted(times, w.start_ms))
        assert {r["boot"] for r in capture.reports[i:i + 50]} == {w.boot}


def test_dedupe_and_minimum_offset_uses_non_csi_packets_and_duplicates(tmp_path):
    rows = [{"host": BASE + 10010, "line": json.dumps(packet(10000, seq=1))},
            {"host": BASE + 10030, "line": json.dumps(packet(10000, seq=1))},
            {"host": BASE + 12001, "line": json.dumps({"type": "hello", "protocolVersion": 1,
             "chip": "ESP32-C6", "firmwareVersion": "0.6.0", "bins": 8, "seq": 2, "timeMs": 12000})}]
    capture = desk.load_capture(fixture(tmp_path, packets=rows))
    assert len(capture.reports) == 1
    assert capture.diagnostics["duplicates_removed"] == 1
    assert capture.offsets == {0: BASE + 1}
    assert capture.reports[0]["at"] == BASE + 10001


@pytest.mark.parametrize("trailing", [False, True])
def test_nonadjacent_duplicate_does_not_infer_a_reboot(tmp_path, trailing):
    ticks = [10000, 10200, 10000] + ([] if trailing else [10400])
    rows = [{"host": BASE + 10000 + i * 200, "line": json.dumps(packet(t))} for i, t in enumerate(ticks)]
    capture = desk.load_capture(fixture(tmp_path, packets=rows))
    assert capture.diagnostics["duplicates_removed"] == 1
    assert capture.diagnostics.get("reboots", 0) == 0
    assert len(capture.reports) == len(ticks) - 1


def test_stale_gap_restarts_full_guard_even_if_same_label_returns(tmp_path):
    samples = [{"host": BASE + t, "idleMs": 0, "locked": False}
               for t in range(0, 200001, 1000) if not 80000 <= t < 90000]
    capture = desk.load_capture(fixture(tmp_path, samples=samples))
    assert desk.label_at(capture.segments, BASE + 82000)[1:] == ("desk_present", True)
    assert desk.label_at(capture.segments, BASE + 82001)[1:] == ("unlabelled", False)
    assert desk.label_at(capture.segments, BASE + 119999)[1:] == ("desk_present", False)
    assert desk.label_at(capture.segments, BASE + 120000)[1:] == ("desk_present", True)
    assert all(not (w.start_ms < BASE + 90000 < w.end_ms) for w in capture.windows)


def test_windows_stay_in_segment_boot_block_and_reuse_representation_a(tmp_path):
    capture = desk.load_capture(fixture(tmp_path, duration=360000,
                  label_function=lambda t: (0, t >= 150000)))
    assert capture.windows
    for w in capture.windows:
        s = capture.segments[w.segment]
        assert s.eligible_ms <= w.start_ms and w.end_ms <= s.end_ms
        assert w.block == (w.end_ms - 1) // desk.BLOCK_MS
        assert desk.label_at(capture.segments, w.start_ms) == (w.segment, w.label, True)
        assert desk.label_at(capture.segments, w.end_ms - 1) == (w.segment, w.label, True)
        rows = [r for r in capture.reports if w.start_ms <= r["at"] < w.end_ms]
        assert len(rows) == 50 and {r["boot"] for r in rows} == {w.boot}
        assert {r["segment"] for r in rows} == {w.segment}
        raw = np.array([[*np.log1p(r["packet"]["amplitude"]), 0.03, 0.07, 1] for r in rows], np.float32)
        np.testing.assert_array_equal(w.x, normalize_window(raw, 8))
        assert (w.start_ms - capture.offsets[w.boot] - 5000) % 2500 == 0


def test_missing_report_intervals_are_not_bridged(tmp_path):
    rows = [{"host": BASE + t + 3, "line": json.dumps(packet(t))}
            for t in range(0, 300001, 200) if not 100000 <= t < 105000]
    capture = desk.load_capture(fixture(tmp_path, packets=rows))
    assert capture.windows
    assert all(not (w.start_ms < BASE + 100000 and w.end_ms > BASE + 105000) for w in capture.windows)


def window(at, label="locked_away", segment=0, boot=0):
    return desk.Window(segment, boot, label, at, at + 10000, np.zeros((50, 11), np.float32))


def toy_windows():
    # Four blocks; multiple whole segments of BOTH labels in each. Synthetic only.
    return [window(BASE + block * desk.BLOCK_MS + offset, desk.CLASSES[k], block * 10 + k)
            for block in range(4) for k, offset in enumerate((700000, 900000))]


def test_embargo_disjointness_uses_full_intervals_and_keeps_exact_boundaries():
    start = BASE + desk.BLOCK_MS
    rows = [window(start - desk.EMBARGO_MS - 10000), window(start - desk.EMBARGO_MS - 9999),
            window(start + 100000), window(start + desk.BLOCK_MS + desk.EMBARGO_MS - 1),
            window(start + desk.BLOCK_MS + desk.EMBARGO_MS)]
    fold = next(f for f in desk.block_folds(rows) if f["start_ms"] == start)
    assert fold["train"] == [0, 4]
    assert fold["test"] == [2]
    for f in desk.block_folds(rows):
        assert set(f["train"]).isdisjoint(f["test"])
        for i in f["train"]:
            assert rows[i].end_ms <= f["start_ms"] - desk.EMBARGO_MS or rows[i].start_ms >= f["end_ms"] + desk.EMBARGO_MS


def test_time_only_features_have_only_clock_inputs():
    rows = toy_windows()
    original = desk.time_features(rows, BASE, 420)
    modified = [desk.replace(w, x=np.full((50, 11), np.nan), label="desk_present", segment=999) for w in rows]
    np.testing.assert_array_equal(original, desk.time_features(modified, BASE, 420))
    assert original.shape == (len(rows), 2)
    assert original[0, 1] == pytest.approx(705000 / 60000)
    np.testing.assert_allclose(desk.time_features(rows, BASE, 480)[:, 0], (original[:, 0] + 1) % 24, atol=1e-6)


def test_shuffle_is_by_segment_and_preserves_features_clock_and_folds():
    rows = [*toy_windows(), desk.replace(toy_windows()[0], start_ms=BASE + 710000, end_ms=BASE + 720000)]
    shuffled, mapping = desk.permute_segments(rows, 101)
    assert Counter(mapping.values()) == Counter({w.segment: w.label for w in rows}.values())
    assert mapping == desk.permute_segments(rows, 101)[1]
    for a, b in zip(rows, shuffled, strict=True):
        assert a.x is b.x and (a.start_ms, a.end_ms, a.boot, a.segment) == (b.start_ms, b.end_ms, b.boot, b.segment)
        assert b.label == mapping[a.segment]
    assert desk.block_folds(rows) == desk.block_folds(shuffled)


@pytest.mark.parametrize("comparison", ["primary", "secondary"])
def test_evaluation_time_only_and_shuffled_control_wiring_no_test_fitting(comparison):
    expected_classes = desk.PAIRS[comparison]
    rows = [desk.replace(w, label=expected_classes[desk.CLASSES.index(w.label)]) for w in toy_windows()]
    third = "idle_long" if comparison == "primary" else "locked_away"
    rows.append(window(BASE + 800000, third, 999))  # Must never enter this comparison.
    calls = []

    def predictor(kind, train, test, seed, origin, utc_offset, classes):
        assert {id(w) for w in train}.isdisjoint({id(w) for w in test})
        block = test[0].block
        assert all(w.end_ms <= block * desk.BLOCK_MS - desk.EMBARGO_MS
                   or w.start_ms >= (block + 1) * desk.BLOCK_MS + desk.EMBARGO_MS for w in train)
        assert origin == BASE and utc_offset == 420
        assert classes == expected_classes
        assert {w.label for w in [*train, *test]} <= set(expected_classes)
        calls.append((kind, seed, tuple(w.label for w in test)))
        return np.full(len(test), 0.5)

    result = desk.evaluate(rows, BASE, predictor=predictor, shuffle_seeds=(101,), classes=expected_classes)
    assert len(result["folds"]) == 4
    assert set(result["pooled"]) == {"time_only:17", "logistic:17", "cnn:17", "cnn:29", "cnn:43"}
    assert {seed for kind, seed, _ in calls if kind == "cnn"} == {17, 29, 43}
    assert len(calls) >= 4 * 5  # Real folds plus any supported shuffled folds.
    assert result["pooled"]["logistic:17"]["auc"] == 0.5  # Synthetic tie wiring, never evidence.
    control = result["shuffle"]["runs"][0]
    assert control["permutation_seed"] == 101 and len(control["segment_labels"]) == 8
    assert set(control["pooled"]) == {"logistic:17", "cnn:17"}
    assert result["checks"]["shuffle"]["cnn:17"]["near_chance"] is None  # One permutation cannot pass.
    assert result["checks"]["diagnostics_pass"] is False


def test_missing_training_classes_remain_unscorable_and_auc_is_null():
    rows = [window(BASE + 700000), window(BASE + desk.BLOCK_MS + 700000, "desk_present", 1)]
    result = desk.evaluate(rows, BASE, predictor=lambda *_: pytest.fail("must skip"))
    assert all("skipped" in f for f in result["folds"])
    assert all(m["samples"] == 0 and m["auc"] is None for m in result["pooled"].values())
    assert not result["shuffle"]["runs"]
    assert desk.classification_metrics([1], [0.7])["recall"]["locked_away"] is None


@pytest.mark.parametrize("comparison", ["primary", "secondary"])
@pytest.mark.parametrize("kind", ["time_only", "logistic", "cnn"])
def test_real_fixed_fit_uses_t1_models_and_time_only_ignores_csi(monkeypatch, kind, comparison):
    monkeypatch.setitem(desk.TRAINING, "logistic_epochs", 1)
    monkeypatch.setitem(desk.TRAINING, "cnn_epochs", 1)
    rng = np.random.default_rng(17)
    classes = desk.PAIRS[comparison]
    rows = [desk.replace(w, label=classes[desk.CLASSES.index(w.label)], x=rng.normal(size=(50, 11)).astype(np.float32)) for w in toy_windows()]
    train, test = rows[:6], rows[6:]
    score = desk._fit_predict(kind, train, test, 17, BASE, 420, classes=classes)
    assert score.shape == (2,) and np.isfinite(score).all() and np.all((score >= 0) & (score <= 1))
    if kind == "time_only":
        for w in rows:
            w.x[:] = np.nan
        np.testing.assert_allclose(score, desk._fit_predict(kind, train, test, 17, BASE, 420, classes=classes))


def test_heuristic_replayed_full_rate_but_scored_only_after_guards(tmp_path):
    capture = desk.load_capture(fixture(tmp_path, label_function=lambda t: (0, t >= 150000)))
    states = [{"calibrated": True, "state": "PRESENCE" if r["label"] == "desk_present" else "NO PRESENCE",
               "presence": r["label"] == "desk_present", "refinements": 2} for r in capture.reports]
    measured = desk.heuristic_metrics(capture, states)
    primary = measured["comparisons"]["primary"]
    assert primary["overall"]["auc"] == 1  # Constructed weak labels, not measured site data.
    assert primary["overall"]["samples"] == sum(r["eligible"] for r in capture.reports)
    assert measured["state_shares_per_class"]["desk_present"]["after_guards"]["PRESENCE"] == 1
    assert measured["state_shares_per_class"]["locked_away"]["after_guards"]["MOTION"] == 0
    assert primary["matched_windows"]["samples"] == len(capture.windows)
    assert measured["max_refinements"] == 2


def test_idle_long_is_separate_unguarded_and_primary_never_uses_it(tmp_path):
    capture = desk.load_capture(fixture(tmp_path, label_function=lambda t: (600000 if t >= 100000 else 0, False)))
    assert desk.label_at(capture.segments, BASE + 100000)[1:] == ("idle_long", True)
    assert {w.label for w in capture.windows} == {"desk_present", "idle_long"}
    states = [{"calibrated": True, "state": "MOTION" if r["label"] == "idle_long" else "PRESENCE",
               "presence": True, "refinements": 0} for r in capture.reports]
    heuristic = desk.heuristic_metrics(capture, states)
    primary, secondary = heuristic["comparisons"]["primary"], heuristic["comparisons"]["secondary"]
    assert primary["missing_eligible_report_classes"] == ["locked_away"]
    assert primary["overall"]["auc"] is None
    assert primary["overall"]["samples"] == sum(r["eligible"] and r["label"] == "desk_present" for r in capture.reports)
    assert secondary["overall"]["samples"] == sum(r["eligible"] for r in capture.reports)
    assert secondary["missing_eligible_report_classes"] == []
    assert heuristic["state_shares_per_class"]["idle_long"]["after_guards"]["MOTION"] == 1
    inv = desk.inventory(capture)
    assert inv["raw_label_reports"]["locked_away"] == 0
    assert inv["raw_label_reports"]["idle_long"] > 0
    assert inv["abab"]["primary"]["alternations"] == 0
    assert inv["abab"]["secondary"]["alternations"] == 1


def test_feature_summaries_are_descriptive_preserve_missing_values_and_guards(tmp_path):
    capture = desk.load_capture(fixture(tmp_path, label_function=lambda t: (600000 if t >= 100000 else 0, False)))
    for r in capture.reports:
        if r["label"] == "idle_long":
            r["packet"]["jitter"] = 0.09
            del r["packet"]["jitterSlow"]
            r["packet"]["amplitude"] = list(range(17, 9, -1))
    result = desk.descriptive_features(capture)
    present, idle = result["per_class"]["desk_present"], result["per_class"]["idle_long"]
    assert result["reference"] is not None
    assert present["raw"]["reports"] > present["after_guards"]["reports"] > 0
    assert present["after_guards"]["jitter"]["mean"] == pytest.approx(0.03)
    assert present["after_guards"]["amplitude_shape_distance"]["mean"] == pytest.approx(0)
    assert idle["after_guards"]["jitter"]["mean"] == pytest.approx(0.09)
    assert idle["after_guards"]["jitterSlow"]["samples"] == 0
    assert idle["after_guards"]["jitterSlow"]["mean"] is None
    assert idle["after_guards"]["amplitude_shape_distance"]["mean"] > 0
    assert result["per_class"]["locked_away"]["raw"]["reports"] == 0


def test_features_without_present_reference_remain_available_with_null_distance(tmp_path):
    capture = desk.load_capture(fixture(tmp_path, label_function=lambda _: (600000, False)))
    result = desk.descriptive_features(capture)
    assert result["reference"] is None
    idle = result["per_class"]["idle_long"]["after_guards"]
    assert idle["reports"] == len(capture.reports)
    assert idle["jitter"]["mean"] == pytest.approx(0.03)
    assert idle["amplitude_shape_distance"]["mean"] is None


def test_missing_primary_class_does_not_disable_secondary_models_or_controls():
    rows = [desk.replace(w, label="idle_long" if w.label == "locked_away" else w.label) for w in toy_windows()]
    reports = [{"at": w.start_ms, "label": w.label} for w in rows]
    capture = desk.Capture(reports, [], [], {}, {}, windows=rows)
    calls = []

    def predictor(kind, train, test, seed, origin, offset, classes):
        assert classes == desk.PAIRS["secondary"]
        assert {w.label for w in [*train, *test]} <= {"idle_long", "desk_present"}
        calls.append((kind, seed))
        return np.full(len(test), 0.5)

    result = desk.evaluate_comparisons(capture, predictor=predictor, shuffle_seeds=(101,))
    assert result["primary"]["missing_report_classes"] == ["locked_away"]
    assert result["primary"]["missing_window_classes"] == ["locked_away"]
    assert result["secondary"]["missing_report_classes"] == []
    assert result["secondary"]["status"] == "scored"
    assert result["secondary"]["shuffle"]["runs"]
    assert ("time_only", 17) in calls and ("cnn", 43) in calls and ("logistic", 17) in calls


def test_inventory_abab_hour_counts_and_unlabelled_counts(tmp_path):
    capture = desk.load_capture(fixture(tmp_path, duration=800000,
                  label_function=lambda t: (0, (t // 200000) % 2 == 1)))
    inv = desk.inventory(capture)
    assert inv["abab"]["primary"]["alternations"] == 4
    assert sum(inv["raw_label_reports"].values()) == len(capture.reports)
    assert sum(h["eligible_reports"] for label in desk.SCORED_LABELS
               for h in inv["hour_of_day_per_class"][label].values()) == sum(r["eligible"] for r in capture.reports)


def test_cli_outputs_only_reports_and_disclaimers_under_200_lines(tmp_path, monkeypatch):
    source = fixture(tmp_path / "capture")
    source_files = {p.name: p.read_bytes() for p in source.iterdir()}
    monkeypatch.setattr(desk, "replay_engine", lambda capture: [
        {"calibrated": False, "state": "CALIBRATING", "presence": False, "refinements": 0} for _ in capture.reports])
    original = desk.evaluate
    monkeypatch.setattr(desk, "evaluate", lambda windows, origin, offset, **kwargs: original(
        windows, origin, offset, **{**kwargs, "predictor": lambda *_, **__: pytest.fail("single-block fit must skip")}))
    out = tmp_path / "out"
    assert desk.main([str(source), "--out", str(out)]) == 0
    assert {p.name for p in out.iterdir()} == {"report.json", "REPORT.md"}
    report = json.loads((out / "report.json").read_text(encoding="utf-8"))
    markdown = (out / "REPORT.md").read_text(encoding="utf-8")
    assert report["task"] == "WIFI-V3-T3" and len(markdown.splitlines()) <= 200
    assert report["inventory"]["present_idle_s"] == 120
    assert report["evaluation"]["primary"]["missing_report_classes"] == ["locked_away"]
    assert report["evaluation"]["secondary"]["missing_report_classes"] == ["idle_long"]
    for wording in ("Weak desk-activity labels", "one site", "one board", "not stationary-person validation", "no vacancy claim"):
        assert wording in markdown
    assert {p.name: p.read_bytes() for p in source.iterdir()} == source_files


def test_output_inside_capture_refused_before_reading(tmp_path):
    with pytest.raises(SystemExit):
        desk.main([str(tmp_path), "--out", str(tmp_path / "out")])


@pytest.mark.parametrize("value", ["0", "-1", "601", "nan", "inf"])
def test_invalid_present_threshold_refused(tmp_path, value):
    with pytest.raises(SystemExit):
        desk.main([str(tmp_path / "capture"), "--out", str(tmp_path / "out"), "--present-idle-s", value])


def test_cli_wires_present_threshold(tmp_path, monkeypatch):
    source = fixture(tmp_path / "capture", label_function=lambda _: (60000, False))
    seen = []
    original = desk.load_capture

    def load(folder, present_idle_s):
        capture = original(folder, present_idle_s)
        seen.append(capture)
        return capture

    monkeypatch.setattr(desk, "load_capture", load)
    monkeypatch.setattr(desk, "replay_engine", lambda capture: [
        {"calibrated": False, "state": "CALIBRATING", "presence": False, "refinements": 0} for _ in capture.reports])
    assert desk.main([str(source), "--out", str(tmp_path / "out"), "--present-idle-s", "30"]) == 0
    assert seen[0].present_idle_s == 30
    assert {r["label"] for r in seen[0].reports if r["label"] != "unlabelled"} == {"ambiguous"}
    report = json.loads((tmp_path / "out/report.json").read_text(encoding="utf-8"))
    assert report["inventory"]["present_idle_s"] == 30


def test_incomplete_tail_is_counted_and_complete_bad_line_refused(tmp_path):
    source = fixture(tmp_path)
    serial = source / "serial-synthetic.jsonl"
    with serial.open("ab") as stream:
        stream.write(b'{"host":')
    assert desk.load_capture(source).diagnostics["incomplete_tail_lines"] == 1
    with serial.open("ab") as stream:
        stream.write(b"\n")
    with pytest.raises(ValueError, match="malformed recorder"):
        desk.load_capture(source)


@pytest.mark.parametrize("changes", [{"amplitude": [1, 2]}, {"jitter": -1}, {"seq": True}, {"timeMs": -1}])
def test_invalid_protocol_is_not_silently_scored(tmp_path, changes):
    rows = [{"host": BASE, "line": json.dumps(packet(0, **changes))}]
    with pytest.raises(ValueError, match="invalid captured protocol"):
        desk.load_capture(fixture(tmp_path, packets=rows))


def test_serial_and_desk_host_clock_reversal_refused(tmp_path):
    rows = [{"host": BASE + 1000, "line": json.dumps(packet(0))},
            {"host": BASE + 999, "line": json.dumps(packet(200))}]
    with pytest.raises(ValueError, match="serial host clock"):
        desk.load_capture(fixture(tmp_path, packets=rows))


def test_node_replay_automatic_calibration_refinement_and_boot_continuity(tmp_path):
    if not shutil.which("node"):
        pytest.skip("Node 24 required for production engine replay")
    # Data is synthetic. Boot marker changes after calibration; like monitor.ts,
    # this breaks continuity but does not discard the existing baseline.
    source = tmp_path / "mapped.jsonl"
    rows = [{"boot": int(t >= 60000), "at": BASE + t, "packet": packet(t if t < 60000 else t - 60000,
             jitter=0.2 if t < 30000 else 0.01, jitterSlow=0.2 if t < 30000 else 0.03)}
            for t in range(0, 180001, 200)]
    source.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    result = subprocess.run(["node", "--experimental-strip-types", str(desk.ROOT / "scripts/replay-wifi-engine-auto.ts"),
                             str(source)], capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stderr
    states = [json.loads(line) for line in result.stdout.splitlines()]
    assert len(states) == len(rows) and states[0]["state"] == "CALIBRATING"
    assert all(s["calibrated"] for s in states if s["at"] >= BASE + 20000)
    assert next(s for s in states if s["boot"] == 1)["state"] != "CALIBRATING"
    assert all("refinements" in s for s in states)
    assert states[-1]["refinements"] > 0
    assert all(s["seq"] == r["packet"]["seq"] and s["timeMs"] == r["packet"]["timeMs"]
               for r, s in zip(rows, states, strict=True))
