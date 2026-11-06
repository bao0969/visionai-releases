import numpy as np
import pytest
import torch

from training.wifi_har.mixed_data import Corpus, dense_windows, features
from training.wifi_har.mixed_train import mask_span, partial_loss


def test_dense_windows_reject_missing_slot_without_shifting():
    ticks = np.arange(101) * 200_000
    power = np.broadcast_to(np.arange(101, dtype=np.float32)[:, None] + 1, (101, 8))
    keep = ticks != 1_000_000
    windows, starts = dense_windows(ticks[keep], power[keep], begin=0, end=20_000_000)
    assert starts.tolist() == [10_000_000]
    assert windows[0, :, 0].tolist() == list(range(51, 101))


def test_masked_values_do_not_enter_gain_reference_or_interpolation():
    rng = np.random.default_rng(5)
    power = np.arange(1, 401, dtype=np.float32).reshape(1, 50, 8)
    x = torch.from_numpy(features(power))
    mask, interpolation = mask_span(x, rng)
    changed = power.copy()
    changed[mask.numpy()] *= 100
    other = torch.from_numpy(features(changed))
    other_mask, other_interpolation = mask_span(other, np.random.default_rng(5))
    assert torch.equal(mask, other_mask)
    assert torch.equal(x[~mask], other[~mask])
    assert torch.equal(interpolation, other_interpolation)
    assert not torch.equal(x[mask], other[mask])


def test_partial_occupied_truth_is_neutral_between_occupied_classes():
    logits = torch.tensor([[0., -1., 2.]])
    assert torch.allclose(partial_loss(logits, torch.tensor([3])),
                          partial_loss(logits[:, [0, 2, 1]], torch.tensor([3])))
    with pytest.raises(ValueError, match="unknown truth"):
        partial_loss(logits, torch.tensor([-1]))


def test_corpus_refuses_exact_signal_leak_across_partitions(tmp_path):
    corpus = Corpus()
    power = np.arange(1, 401, dtype=np.float32).reshape(1, 50, 8)
    corpus.add("a", "train", "first", 0, power, np.asarray([0]), "a")
    corpus.add("b", "regression", "second", 1, power, np.asarray([0]), "b")
    with pytest.raises(ValueError, match="cross development partitions"):
        corpus.save(tmp_path / "corpus.npz")
