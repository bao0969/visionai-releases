import io
import struct

import numpy as np
import pytest
import torch

from training.wifi_har.mixed_ghostline import parse_datagrams
from training.wifi_har.mixed_long import inputs, micros, to_coarse


def test_decimal_annotation_clock_retains_microseconds():
    assert micros("1532363157.091") == 1532363157091000
    assert micros("1532363157.091002") == 1532363157091002
    with pytest.raises(ValueError, match="precision"):
        micros("1532363157.0910024")


def test_differential_view_cancels_common_mode_time_varying_gain():
    x = torch.zeros(1, 50, 8)
    x[0, 12:, 3] = 2
    gain = torch.arange(50).reshape(1, 50, 1).float()
    reference = inputs(x, "differential")
    assert torch.equal(inputs(x + gain, "differential"), reference)
    assert reference[0, -1, 3] == 2


def test_coarse_windows_average_measured_power_before_taking_log():
    power = np.ones((1, 50, 8), np.float32)
    power[:, 0] = 6
    coarse = to_coarse(np.log(power))
    assert coarse.shape == (1, 10, 8)
    assert np.allclose(np.exp(coarse[0, 0]), 2)
    assert np.allclose(coarse[0, 1:], 0)


def test_router_only_decoder_rejects_truncation_and_excludes_other_packets():
    def frame(tick, payload):
        return struct.pack("<QH", tick, len(payload)) + payload

    valid = struct.pack("<IBBHIIbbH", 0xc5110001, 1, 1, 192, 2412, 42, -50, -90, 0) + bytes(384)
    ignored = struct.pack("<I", 0xc5110002) + bytes(32)
    payload = frame(100, ignored) + frame(200, valid) + frame(250, valid)
    lanes, first, audit = parse_datagrams(io.BytesIO(payload))
    assert first == 100 and set(lanes) == {1}
    assert len(lanes[1]) == 1 and audit["duplicate_sequence"] == 1
    with pytest.raises(ValueError, match="datagram length"):
        parse_datagrams(io.BytesIO(payload[:-1]))
