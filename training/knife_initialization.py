"""Keep a checkpoint's SPPF activation when rebuilding its knife head.

The installed Ultralytics SPPF constructor uses Identity for cv1, while the
official YOLO11 checkpoints store SiLU there. Both have identical state_dict
keys, so a complete tensor-transfer log does not establish equivalent features.
"""
from __future__ import annotations

import copy
from torch import nn
from ultralytics.nn.modules.block import SPPF
from ultralytics.models.yolo.detect.train import DetectionTrainer


def preserve_sppf_activations(target: nn.Module, source: nn.Module) -> list[dict[str, str]]:
    """Copy only verified parameter-free SPPF.cv1 activations; keep all weights."""
    source_modules = dict(source.named_modules())
    replacements = []
    for name, module in target.named_modules():
        if not isinstance(module, SPPF):
            continue
        original = source_modules.get(name)
        if not isinstance(original, SPPF):
            raise ValueError(f"SPPF checkpoint layout differs at {name}")
        old, new = original.cv1.act, module.cv1.act
        if not isinstance(old, (nn.SiLU, nn.Identity)) or not isinstance(new, (nn.SiLU, nn.Identity)):
            raise ValueError(f"Unsupported SPPF activation transfer at {name}")
        # Validate every match before modifying any module.
        replacements.append((name, module, old, type(new).__name__))
    report = []
    for name, module, original, constructor_name in replacements:
        module.cv1.act = copy.deepcopy(original)
        report.append({"module": name, "constructor": constructor_name, "checkpoint": type(original).__name__})
    return report


class CheckpointCompatibleKnifeTrainer(DetectionTrainer):
    """Use the upstream class-name remap and retain checkpoint feature semantics."""

    def get_model(self, cfg=None, weights=None, verbose=True):
        model = super().get_model(cfg=cfg, weights=weights, verbose=verbose)
        if weights is not None:
            source = weights["model"] if isinstance(weights, dict) else weights
            self.checkpoint_activation_transfer = preserve_sppf_activations(model, source)
        return model
