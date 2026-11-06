"""Synthetic filter correctness; no human activity/accuracy ground truth."""
import hashlib
import json

import pytest

from training.wifi_har.capture_filter import QualityFilter, band, run

BASE = 1_793_000_000_000


def status(t=10000, boot=7, wifi="connected"):
    return dict(type="status", protocolVersion=1, boot=boot, seq=t // 200,
                timeMs=t, wifi=wifi, rssi=-60, channel=6, csiEnabled=True,
                firmwareVersion="0.6.4", csiPackets=t, dropped=0)


def packet(t, boot=7, score=.05):
    return dict(type="csi_features", protocolVersion=1, boot=boot, seq=t // 200 + 1,
                timeMs=t, csiPackets=t, dropped=0, windowPackets=8, csiLen=512,
                channel=6, rssi=-60, amplitude=list(range(10, 18)),
                jitter=score / 2, jitterSlow=score, password="must-not-export")


def feed(cleaner, t, **kw):
    boot = kw.get("boot", 7)
    cleaner.feed(BASE + t, status(t, boot), "serial-20261105-10.jsonl")
    return cleaner.feed(BASE + t, packet(t, **kw), "serial-20261105-10.jsonl")


def test_nonoverlapping_windows_keep_ground_truth_unknown():
    cleaner = QualityFilter()
    windows = [row for t in range(10000, 30000, 200) if (row := feed(cleaner, t))]
    assert len(windows) == 2
    assert windows[0]["end_ms"] < windows[1]["start_ms"]
    assert all(w["support"] == 1 and w["reports"] == 50 for w in windows)
    assert all(w["label"] is None and not w["supervised_training_eligible"] for w in windows)
    assert "password" not in json.dumps(windows) and "must-not-export" not in json.dumps(windows)


@pytest.mark.parametrize("change", ["boot", "gap", "missing_lag", "counter", "channel"])
def test_windows_cannot_cross_bad_radio_boundaries(change):
    cleaner = QualityFilter()
    windows = []
    for i in range(60):
        t = 10000 + i * 200 + (5000 if change == "gap" and i >= 30 else 0)
        boot = 8 if change == "boot" and i >= 30 else 7
        p = packet(t, boot)
        if change == "missing_lag" and i == 30:
            del p["jitterSlow"]
        if change == "counter" and i >= 30:
            p["dropped"] = 1
        if change == "channel" and i >= 30:
            p["channel"] = 11
        cleaner.feed(BASE + t, status(t, boot), "serial-20261105-10.jsonl")
        row = cleaner.feed(BASE + t, p, "serial-20261105-10.jsonl")
        if row:
            windows.append(row)
    assert windows == []


def test_replay_legacy_status_loss_and_buffered_delivery_are_quarantined():
    cleaner = QualityFilter()
    for t in range(10000, 16000, 200):
        feed(cleaner, t)
    assert cleaner.feed(BASE + 16000, packet(15800), "serial-20261105-10.jsonl") is None
    assert cleaner.counts["duplicate_or_clock_replay"] == 1
    legacy = packet(16000)
    del legacy["boot"]
    cleaner.feed(BASE + 16000, legacy, "serial-20261105-10.jsonl")
    assert cleaner.counts["legacy_without_boot"] == 1
    cleaner.feed(BASE + 30000, packet(30000), "serial-20261105-10.jsonl")
    assert cleaner.counts["missing_fresh_connected_status"] == 1
    cleaner = QualityFilter()
    for t in range(10000, 20000, 200):
        cleaner.feed(BASE, status(t), "serial-20261105-10.jsonl")
        assert cleaner.feed(BASE, packet(t), "serial-20261105-10.jsonl") is None
    assert cleaner.counts["rejected_window_timing_or_delivery"] == 1


def test_variation_bands_do_not_force_classes_from_flat_or_short_data():
    assert band(.1, [.1] * 29) == "insufficient_bootstrap"
    assert band(.1, [.1] * 30) == "undifferentiated"
    assert band(0, [i / 100 for i in range(30)]) == "lower_variation"
    assert band(.5, [i / 100 for i in range(30)]) == "higher_variation"


def test_replayed_previous_boot_cannot_duplicate_exported_windows():
    cleaner = QualityFilter()
    windows = []
    for boot in (7, 8, 7):
        for t in range(10000, 20000, 200):
            row = feed(cleaner, t, boot=boot)
            if row:
                windows.append(row)
    assert len(windows) == 2
    assert len({row["id"] for row in windows}) == 2
    assert cleaner.counts["duplicate_or_clock_replay"] == 50


def test_streaming_snapshot_is_reproducible_private_and_freezes_first_30(tmp_path):
    source = tmp_path / "raw"
    source.mkdir()
    path = source / "serial-20261105-10.jsonl"

    def append(start, end):
        with path.open("a", encoding="utf-8") as stream:
            for i in range(start, end):
                t = 10000 + i * 200
                for p in (status(t), packet(t, score=.01 + (i // 50) / 100)):
                    stream.write(json.dumps(dict(host=BASE + t, line=json.dumps(p), token="private-wrapper")) + "\n")

    append(0, 1600)
    before = path.read_bytes()
    first = run(source, tmp_path / "filtered")
    assert first["counts"]["quality_windows"] == 32
    assert first["supervised_labels_created"] == 0 and not first["recognition_accuracy_measured"]
    assert first["sources"][0]["sha256"] == hashlib.sha256(before).hexdigest()
    again = run(source, tmp_path / "filtered")
    assert again["windows_sha256"] == first["windows_sha256"]
    assert path.read_bytes() == before
    append(1600, 1650)
    later = run(source, tmp_path / "filtered")
    assert later["counts"]["quality_windows"] == 33
    assert later["sessions"][0]["q25_q75"] == first["sessions"][0]["q25_q75"]
    text = (tmp_path / "filtered/windows.jsonl").read_text()
    assert "must-not-export" not in text and "private-wrapper" not in text
    assert all(json.loads(line)["label"] is None for line in text.splitlines())


def test_invalid_and_partial_records_never_create_usable_windows(tmp_path):
    source = tmp_path / "raw"
    source.mkdir()
    (source / "serial-20261105-10.jsonl").write_bytes(b'{"host":NaN,"line":"private"}\n' + b'x' * 9000 + b'\n{"partial":')
    result = run(source, tmp_path / "filtered")
    assert result["counts"]["invalid_record"] == 1
    assert result["counts"]["oversized_or_incomplete_record"] == 2
    assert result["supervised_labels_created"] == 0
    assert (tmp_path / "filtered/windows.jsonl").read_text() == ""
