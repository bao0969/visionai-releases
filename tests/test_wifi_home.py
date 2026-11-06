"""Synthetic fixtures test intake and leakage guards, never recognition evidence."""
import csv
import json
from types import SimpleNamespace

import numpy as np
import pytest

from training.wifi_har.home_data import HASHES, partition, read_csv, report_windows
from training.wifi_har.home_train import features, measured, rank, train
from training.wifi_har.home_models import Logistic, load


def raw_csv(path, ticks, bad_component=None):
    with path.open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=("type", "data", "len", "rx_state", "local_timestamp",
                                              "rssi", "agc_gain", "fft_gain", "channel"))
        writer.writeheader()
        for tick in ticks:
            values = [1, -2] * 64
            if bad_component is not None:
                values[5] = bad_component
            writer.writerow(dict(type="CSI_DATA", data=json.dumps(values), len=128,
                rx_state=0, local_timestamp=tick, rssi=-50, agc_gain=40, fft_gain=5, channel=6))


def test_source_clock_is_preserved_and_resets_rejected(tmp_path):
    source = tmp_path / "raw.csv"
    raw_csv(source, [500000, 502123, 510345])
    csi, ticks, nuisance = read_csv(source)
    assert csi.shape == (3, 128) and csi.dtype == np.int8
    assert ticks.tolist() == [500000, 502123, 510345]
    assert nuisance.shape == (3, 4)
    for invalid in ([500, 500], [500, 400]):
        raw_csv(source, invalid)
        with pytest.raises(ValueError, match="non-increasing"):
            read_csv(source)
    raw_csv(source, [500, 600], bad_component=128)
    with pytest.raises(ValueError, match="invalid raw"):
        read_csv(source)


def test_corrupt_uart_timestamp_is_dropped_without_repair(tmp_path):
    source = tmp_path / "raw.csv"
    raw_csv(source, [*range(500000, 590000, 2000), 90067230300752303, 592000])
    csi, ticks, _, rejected = read_csv(source, skip_malformed=True)
    assert rejected == {"malformed_rows": 1}
    assert len(csi) == 46 and ticks[-1] == 592000
    assert 90067230300752303 not in ticks
    raw_csv(source, [500000, 90067230300752303, 592000])
    with pytest.raises(ValueError, match="over 5%"):
        read_csv(source, skip_malformed=True)
    raw_csv(source, [*range(500000, 590000, 2000), 1187564191, 592000])
    _, ticks, _, rejected = read_csv(source, skip_malformed=True)
    assert rejected == {"isolated_clock_spike": 1} and ticks[-1] == 592000
    raw_csv(source, [*range(500000, 590000, 2000), 10, 2010])
    with pytest.raises(ValueError, match="non-increasing"):
        read_csv(source, skip_malformed=True)


def test_session_partitions_are_whole_files_and_work_is_not_walking():
    assert len(HASHES) == 9
    for label in ("empty", "sleep", "work"):
        assert [partition(f"{label}_{i}.csv") for i in (1, 2, 3)] == ["train", "validation", "test"]
    with pytest.raises(ValueError):
        partition("walking_1.csv")


def test_missing_time_is_never_imputed_and_normalization_is_local():
    reports = [dict(timeMs=t, amplitude=[10 + j + t % 13 for j in range(8)],
                    jitter=.1, jitterSlow=.2) for t in range(200, 40200, 200)]
    original, starts, _ = report_windows(reports)
    assert len(original) > 0
    gap_start, gap_end = 14000, 18000
    with_gap = [r for r in reports if not gap_start <= r["timeMs"] <= gap_end]
    windows, valid_starts, _ = report_windows(with_gap)
    assert len(windows) < len(original)
    assert not any(s <= gap_end and s + 10000 > gap_start for s in valid_starts)
    matched = int(np.flatnonzero(starts == valid_starts[0])[0])
    np.testing.assert_allclose(windows[0], original[matched])
    with pytest.raises(ValueError, match="clock must increase"):
        report_windows([reports[1], reports[0]])
    assert starts.min() >= 5000


def test_numpy_features_match_existing_torch_reference():
    import torch
    from training.wifi_har.models import statistics
    x = np.random.default_rng(17).normal(size=(4, 50, 11)).astype(np.float32)
    np.testing.assert_allclose(features(x), statistics(torch.tensor(x), 5).numpy(), rtol=3e-5, atol=2e-6)
    assert features(x, "dynamics").shape == (4, 68)
    assert features(x, "jitter").shape == (4, 20)


def test_threshold_selection_penalizes_false_empty_and_worst_still_activity():
    y = [0, 0, 1, 1, 1, 1]
    activities = ["empty", "empty", "sleep", "sleep", "work", "work"]
    high_false = measured(y, [.8, .8, .9, .9, .9, .9], .5, activities)
    safe = measured(y, [.1, .1, .9, .1, .9, .9], .5, activities)
    misses_sleep = measured(y, [.1, .1, .1, .1, .9, .9], .5, activities)
    assert rank(safe) > rank(high_false)
    assert rank(safe) > rank(misses_sleep)
    assert safe["confusion_empty_present"] == [[2, 0], [1, 3]]


def test_frozen_selection_cannot_be_overwritten(tmp_path):
    (tmp_path / "selection.json").write_text("{}")
    with pytest.raises(ValueError, match="already frozen"):
        train(SimpleNamespace(output=tmp_path))


@pytest.mark.parametrize("gamma", [0., 1.])
def test_optimized_models_fit_only_training_and_roundtrip_without_pickle(tmp_path, gamma):
    x = np.array([[-3., -2.], [-2., -1.], [-1., -2.], [1., 2.], [2., 1.], [3., 2.]])
    y = np.array([0, 0, 0, 1, 1, 1])
    model = Logistic(c=10, gamma=gamma).fit(x, y, (np.array([[10000., 10000.]]), [0]))
    np.testing.assert_allclose(model.mean, x.mean(0))
    assert model.fit_info["converged"]
    assert ((model.predict_proba(x)[:, 1] >= .5) == y).all()
    original = model.predict_proba(x)
    model.predict_proba(np.array([[1e9, -1e9]]))
    np.testing.assert_array_equal(original, model.predict_proba(x))
    path = tmp_path / "candidate.npz"
    model.save(path)
    np.testing.assert_allclose(load(path).predict_proba(x), original, rtol=0, atol=0)


def test_capture_omits_unknown_secret_fields_and_refuses_ambiguous_devices():
    from training.wifi_har.capture import choose_port, radio_diagnostics, sanitized
    packet = dict(type="csi_features", protocolVersion=1, seq=1, timeMs=200,
        csiPackets=10, windowPackets=10, dropped=0, channel=6, csiLen=128, rssi=-50,
        amplitude=list(range(8)), jitter=.01, password="must-not-be-kept", endpoint="private-url")
    stored = json.loads(sanitized(json.dumps(packet)))
    assert stored["amplitude"] == list(range(8))
    assert "password" not in stored and "endpoint" not in stored
    ports = [SimpleNamespace(device="COM9", vid=0x303A, pid=0x1001)]
    assert choose_port(ports) == "COM9"
    assert choose_port(ports + [SimpleNamespace(device="COM10", vid=0x303A, pid=0x1001)]) is None
    assert sanitized("# diagnostic IP or credentials") is None
    diagnostics = radio_diagnostics("# csi rx_cb=ESP_OK config=ESP_OK ip=10.2.3.4 ping_ok=50 ping_timeout=4 callbacks=100 ssid=private locked=512")
    assert diagnostics == dict(rx_cb="ESP_OK", config="ESP_OK", ping_ok=50, ping_timeout=4, callbacks=100, locked=512)


def test_serial_timeouts_reassemble_bounded_lines_instead_of_dropping_them():
    from training.wifi_har.capture import LineFramer
    framer = LineFramer()
    assert framer.feed(b'{"type":"status",') is None
    assert framer.feed(b'"seq":2}\n') == b'{"type":"status","seq":2}\n'
    assert framer.feed(b'x' * 2049) is None
    assert framer.feed(b'private-tail\n') is None
    assert framer.dropped == 1 and framer.pending == b''
    assert framer.feed(b'{"ok":true}\n') == b'{"ok":true}\n'


def test_uplink_health_never_retains_identity_addresses_or_tokens():
    from training.wifi_har.capture import uplink_diagnostics
    line = ("# uplink paired=yes device=private-device active=no interval_ms=15000 "
            "ok=12 fail=3 last_http=200 endpoint=private-url token=must-not-be-kept")
    assert uplink_diagnostics(line) == dict(paired=True, active=False, interval_ms=15000,
                                          ok=12, fail=3, last_http=200)
    assert uplink_diagnostics("# unrelated token=private") is None
    assert uplink_diagnostics("# uplink paired=secret last_http=secret") is None


def test_scan_health_retains_only_matching_channel_and_signal():
    from training.wifi_har.capture import scan_diagnostics
    assert scan_diagnostics("# scan networks=8 configured_ssid channel=6 rssi=-60 channel=11 rssi=-80 token=private") == {
        "visible_networks": 8, "configured_matches": [{"channel": 6, "rssi": -60}, {"channel": 11, "rssi": -80}]}
    assert scan_diagnostics("# scan networks=3 configured_ssid not found on 2.4 GHz") == {
        "visible_networks": 3, "configured_matches": []}
    assert scan_diagnostics("# scan SSID=private-network") is None
