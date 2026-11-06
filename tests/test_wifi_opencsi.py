"""Research intake/selection correctness; fixtures do not prove sensing accuracy."""
import numpy as np
import pytest

from training.wifi_har.opencsi_data import LABELS, SPLITS, phases
from training.wifi_har.opencsi_train import classify, operating_point, rank


def test_rooms_and_same_room_chip_swap_cannot_cross_partitions():
    assert SPLITS == {"envA_S3": "train", "envA_C6": "train", "envB_S3prime": "validation", "envC_C3": "test"}


def test_motion_selection_must_reject_still_false_positives():
    y = np.array([0, 0, 1, 1, 2, 2])
    wrong = operating_point(y, np.array([.1, .1, .9, .9, .9, .9]), .5, "moving")
    right = operating_point(y, np.array([.1, .1, .1, .1, .9, .1]), .5, "moving")
    assert wrong["worst_false_rate"] == 1.
    assert rank(right) > rank(wrong)
    with pytest.raises(ValueError, match="all three"):
        operating_point(y[:4], np.zeros(4), .5, "occupancy")


def test_combined_metrics_count_missed_and_spurious_classes():
    y = np.array([0, 0, 1, 1, 2, 2])
    result = classify(y, np.array([False, True, True, True, True, True]),
                      np.array([False, False, False, True, True, True]))
    assert result["confusion_empty_static_moving"] == [[1, 1, 0], [0, 1, 1], [0, 0, 2]]
    assert result["support"] == [2, 2, 2]
    assert result["recall"] == [.5, .5, 1.]


def test_bootstrap_must_be_declared_empty_and_annotations_cannot_overlap(tmp_path):
    import json
    folder = tmp_path / "example"
    folder.mkdir()
    p = folder / "annotations.jsonl"
    rows = [dict(start_ts=a, end_ts=b, fine_label=label) for a, b, label in (
        (1000, 1300, "empty_room"), (1310, 1490, "occupied_static"),
        (1500, 1620, "occupied_moving"), (1630, 1750, "empty_room"))]
    def save():
        p.write_text("\n".join(json.dumps(r) for r in rows))
    save()
    assert len(phases(tmp_path, "example")) == 4 and LABELS["occupied_static"] == 1
    rows[0]["fine_label"] = "occupied_static"
    save()
    with pytest.raises(ValueError, match="truth protocol"):
        phases(tmp_path, "example")
    rows[0]["fine_label"] = "empty_room"
    rows[1]["start_ts"] = 1200
    save()
    with pytest.raises(ValueError, match="truth protocol"):
        phases(tmp_path, "example")


def test_window_truth_never_bridges_gap_or_reserved_bootstrap():
    from training.wifi_har.opencsi_data import link_windows
    rng = np.random.default_rng(17)
    clocks = np.arange(1000., 1750., .05)
    csi = np.tile(np.arange(104, dtype=np.int16) % 40 + 20, (len(clocks), 1))
    csi += rng.integers(-2, 3, size=csi.shape, dtype=np.int16)
    intervals = [dict(start_ts=a, end_ts=b, fine_label=label) for a, b, label in (
        (1000, 1300, "empty_room"), (1310, 1490, "occupied_static"),
        (1500, 1620, "occupied_moving"), (1630, 1750, "empty_room"))]
    observed = ~((clocks >= 1180) & (clocks < 1185))
    windows, coverage = link_windows(csi[observed], clocks[observed], intervals)
    assert coverage["bootstrap_reports"] >= 100
    assert len(windows) > 100 and {w[1] for w in windows} == {0, 1, 2}
    for x, y, age, start in windows:
        assert x.shape == (18,) and np.isfinite(x).all()
        # Reports timestamp the END of their 200 ms measurement interval.
        assert start >= 1130 and not (start - .2 < 1185 - 1e-6 and start + 9.8 > 1180 + 1e-6)
        phase = next(p for p in intervals if p["start_ts"] + 10 <= start and start + 10 <= p["end_ts"] - 1)
        assert y == LABELS[phase["fine_label"]] and age == start - phase["start_ts"]
    assert any(y == 1 and age >= 130 for _, y, age, _ in windows)
    assert any(y == 0 and age < 120 for _, y, age, _ in windows)
