"""CPU-only regression for parameter-free checkpoint architecture transfer."""
import copy
import unittest

try:
    import torch
    from torch import nn
    from ultralytics.nn.modules.block import SPPF
    from training.knife_initialization import preserve_sppf_activations
except ModuleNotFoundError as error:
    if error.name.split('.')[0] not in {"torch", "ultralytics"}:
        raise
    torch = None


@unittest.skipIf(torch is None, "optional PyTorch/Ultralytics training runtime is not installed")
class KnifeInitializationTests(unittest.TestCase):
    def pair(self, activation):
        torch.manual_seed(73)
        target = nn.Sequential(SPPF(8, 8), nn.Conv2d(8, 2, 1)).eval()
        target[0].cv1.act = nn.Identity()
        source = copy.deepcopy(target)
        source[0].cv1.act = activation
        return source, target

    def test_tensor_transfer_alone_does_not_preserve_pretrained_features(self):
        source, target = self.pair(nn.SiLU(inplace=True))
        pixels = torch.rand(1, 8, 12, 12)
        with torch.inference_mode():
            self.assertFalse(torch.allclose(source(pixels), target(pixels)))
        before = {key: value.clone() for key, value in target.state_dict().items()}
        report = preserve_sppf_activations(target, source)
        self.assertEqual(report, [{"module": "0", "constructor": "Identity", "checkpoint": "SiLU"}])
        with torch.inference_mode():
            torch.testing.assert_close(target(pixels), source(pixels), rtol=0, atol=0)
        self.assertIsNot(target[0].cv1.act, source[0].cv1.act)
        for key, value in before.items():
            self.assertTrue(torch.equal(value, target.state_dict()[key]))

    def test_checkpoint_identity_stays_identity_instead_of_forcing_silu(self):
        source, target = self.pair(nn.Identity())
        target[0].cv1.act = nn.SiLU()
        preserve_sppf_activations(target, source)
        self.assertIsInstance(target[0].cv1.act, nn.Identity)

    def test_unsupported_learned_activation_is_rejected_without_partial_change(self):
        source, target = self.pair(nn.PReLU())
        with self.assertRaisesRegex(ValueError, "Unsupported SPPF activation"):
            preserve_sppf_activations(target, source)
        self.assertIsInstance(target[0].cv1.act, nn.Identity)

    def test_changed_checkpoint_layout_is_rejected(self):
        _, target = self.pair(nn.Identity())
        with self.assertRaisesRegex(ValueError, "checkpoint layout differs"):
            preserve_sppf_activations(target, nn.Sequential(nn.Identity()))


if __name__ == "__main__":
    unittest.main()
