import numpy as np
import torch

from training.wifi_har.mixed_v2 import guarded_office_windows, view_input


def test_office_cut_excludes_guard_and_cross_boundary_windows():
    clock = np.arange(1001) * 200_000
    power = np.broadcast_to(np.arange(1001, dtype=np.float32)[:, None] + 1, (1001, 8))
    (_, train), (_, tail) = guarded_office_windows(clock, power)
    assert len(train) and len(tail)
    assert train[-1] + 10_000_000 <= 145_000_000
    assert tail[0] >= 175_000_000


def test_temporal_view_discards_band_offset_without_using_future_targets():
    x = torch.arange(100, dtype=torch.float32).reshape(2, 50, 1).repeat(1, 1, 8)
    offset = torch.arange(8).reshape(1, 1, 8) * 2
    assert torch.equal(view_input(x + offset, "temporal"), view_input(x, "temporal"))
    future = x.clone()
    future[:, 15:] += 123
    assert torch.equal(view_input(future, "temporal")[:, :15], view_input(x, "temporal")[:, :15])
