"""Bounded, truth-independent tiled knife research with existing ONNX weights.

Four overlapping regions enlarge small objects. Full-frame evidence is retained;
tiles never use ground-truth boxes, pose labels or a test-specific crop.
"""
from __future__ import annotations

import math

from training import evaluate_knife_candidates as parity
from training.evaluate_knife_ensemble import fuse

FULL_THRESHOLD = 0.20
FALSE_RATE_BUDGET = 0.01
TILE_THRESHOLDS = [round(0.20 + 0.05 * i, 2) for i in range(15)]
RECIPE = "full-frame knife-v2 .20 + COCO knife .20; four 60%-width/height corner crops; retain full-frame evidence; tile IoS NMS .45"


def tile_regions(width: int, height: int) -> list[tuple[int, int, int, int]]:
    if width < 2 or height < 2:
        raise ValueError("frame must have at least two pixels per axis")
    w, h = math.ceil(width * 0.60), math.ceil(height * 0.60)
    return list(dict.fromkeys((x, y, x + w, y + h)
                for y in (0, height - h) for x in (0, width - w)))


def tile_predictions(session, frame) -> list:
    height, width = frame.shape[:2]
    candidates = []
    for x1, y1, x2, y2 in tile_regions(width, height):
        for box, score in parity.run_model(session, frame[y1:y2, x1:x2], parity.model_input_size(session)):
            candidates.append(([box[0] + x1, box[1] + y1, box[2] + x1, box[3] + y1], score))
    return parity.production_nms(candidates)


def combine(sample: dict, tile_threshold: float | None) -> list:
    full = fuse(sample["baseline_predictions"], sample["auxiliary_predictions"], FULL_THRESHOLD)
    if tile_threshold is None:
        return full
    additions = [(box, score) for box, score in sample["tile_predictions"] if score >= tile_threshold
                 and not any(parity.overlap_smaller(box, other) > 0.45 for other, _ in full)]
    return full + additions


def score(samples: list[dict], tile_threshold: float | None) -> dict:
    return parity.score_samples([{**s, "predictions": combine(s, tile_threshold)} for s in samples], 0.0)


def select_on_val(samples: list[dict]) -> tuple[float | None, dict, list[dict]]:
    """Choose highest recall within the declared negative-image budget on VAL.

    Baseline uses knife-v2 .20; full-frame COCO .20 is fixed before tiled VAL.
    Include tiles-disabled. If even that exceeds budget, report ineligible.
    """
    baseline = parity.score_samples([{**s, "predictions": s["baseline_predictions"]} for s in samples], 0.20)
    count = baseline["negative_images_with_false_knife"]["of"]
    if not count:
        raise ValueError("VAL needs negatives to calibrate false alarms")
    maximum = baseline["negative_images_with_false_knife"]["count"] + math.floor(FALSE_RATE_BUDGET * count)
    sweep = [{"tile_threshold": threshold, "metrics": score(samples, threshold)}
             for threshold in [None, *TILE_THRESHOLDS]]
    choices = [r for r in sweep if r["metrics"]["negative_images_with_false_knife"]["count"] <= maximum]
    if not choices:
        raise ValueError("fixed full-frame recipe exceeds the declared VAL false-alarm budget")
    # Prefer no tiles at equal recall, then higher tile threshold: lower cost/noise.
    chosen = max(choices, key=lambda r: (r["metrics"]["knife_images_found"]["found"],
                                       r["metrics"]["boxes"]["tp"],
                                       r["tile_threshold"] is None,
                                       r["tile_threshold"] or 0))
    return chosen["tile_threshold"], baseline, sweep
