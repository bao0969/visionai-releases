"""Offline public knife ensemble: keep knife-v2 evidence, add COCO knife boxes.

VAL calibrates the auxiliary threshold. TEST requires the locked VAL report.
This is inference research, not another training run or automatic deployment.
"""
from __future__ import annotations

import argparse
import ast
import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from training import evaluate_knife_candidates as parity
from training.prepare_knife_public_pilot import source_path, validate_labels

COCO_KNIFE_INDEX = 43
BASELINE_THRESHOLD = 0.20
AUX_THRESHOLDS = [round(0.20 + 0.05 * i, 2) for i in range(15)]
POLICY = "keep every baseline box; auxiliary duplicates suppressed at IoS>0.45; no cross-model suppression of baseline"


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class CocoKnifeView:
    """Expose only xywh and class 43; never max person/phone scores as knives."""

    def __init__(self, session):
        self.session = session

    def get_inputs(self):
        return self.session.get_inputs()

    def run(self, names, inputs):
        raw = self.session.run(names, inputs)[0]
        if raw.ndim != 3 or raw.shape[0] != 1 or raw.shape[1] != 84:
            raise ValueError("COCO auxiliary must have raw channel-first [1,84,N] output")
        return [raw[:, [0, 1, 2, 3, 4 + COCO_KNIFE_INDEX], :]]


def fuse(baseline: list, auxiliary: list, auxiliary_threshold: float | None) -> list:
    kept = [(box, score) for box, score in baseline if score >= BASELINE_THRESHOLD]
    if auxiliary_threshold is None:
        return kept
    # Each model already applied its own production NMS. Keep the baseline
    # even if an overlapping auxiliary box has a larger uncalibrated score.
    additions = [(box, score) for box, score in auxiliary if score >= auxiliary_threshold
                 and not any(parity.overlap_smaller(box, other) > 0.45 for other, _ in kept)]
    return kept + additions


def score(samples: list[dict], auxiliary_threshold: float | None) -> dict:
    return parity.score_samples([{**r, "predictions": fuse(r["baseline_predictions"],
        r["auxiliary_predictions"], auxiliary_threshold)} for r in samples], 0.0)


def choose_threshold(samples: list[dict]) -> float | None:
    target = score(samples, None)["negative_images_with_false_knife"]["count"]
    for threshold in AUX_THRESHOLDS:
        if score(samples, threshold)["negative_images_with_false_knife"]["count"] <= target:
            return threshold
    return None  # disable auxiliary; do not pretend the final sweep value matched


def research_checks(baseline: dict, ensemble: dict) -> dict:
    """Preregistered ensemble bar; the standalone legacy gate is kept separately.

    Preserving baseline evidence motivates non-regression per slice, rather
    than requiring strict gains in slices the baseline already solves.
    """
    checks = {"overall_positive_image_recall_improves":
                  ensemble["knife_images_found"]["rate"] > baseline["knife_images_found"]["rate"],
              "negative_false_knife_rate_within_1_point":
                  ensemble["negative_images_with_false_knife"]["rate"] <=
                  baseline["negative_images_with_false_knife"]["rate"] + 0.01,
              "box_recall_does_not_decrease": ensemble["boxes"]["recall"] >= baseline["boxes"]["recall"]}
    for kind, values in baseline["by_kind"].items():
        if values["found_rate"] is not None:
            checks[f"{kind}_positive_image_recall_does_not_decrease"] = (
                ensemble["by_kind"][kind]["found_rate"] >= values["found_rate"])
    for size, values in baseline["by_knife_size"].items():
        if values["recall"] is not None:
            checks[f"{size}_box_recall_does_not_decrease"] = ensemble["by_knife_size"][size]["recall"] >= values["recall"]
    return checks


def predictions(dataset: Path, split: str, baseline_path: Path, coco_path: Path,
                workers: int, cache_path: Path) -> tuple[list[dict], dict]:
    import onnxruntime as ort

    manifest_path = dataset / "split_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    fingerprints = []
    for r in manifest["records"]:
        if r["split"] != split:
            continue
        image, label = source_path(dataset, r["image"]), source_path(dataset, r["label"])
        image_hash, label_hash = digest(image), digest(label)
        if image_hash != r["sha256"]:
            raise ValueError("held-out image bytes changed since source audit")
        validate_labels(label.read_text(encoding="utf-8"), r["boxes"])
        fingerprints.append([r["image"], image_hash, label_hash])
    key = {"dataset_manifest_sha256": digest(manifest_path), "split": split,
           "models": {"baseline": digest(baseline_path), "coco": digest(coco_path)},
           "selector": COCO_KNIFE_INDEX, "evaluator_sha256": digest(Path(__file__)),
           "parity_sha256": digest(Path(parity.__file__)), "heldout_files": fingerprints}
    if cache_path.exists():
        cached = json.loads(cache_path.read_text(encoding="utf-8"))
        if cached["key"] != key:
            raise ValueError("prediction cache provenance changed; use a new cache path")
        return cached["samples"], key
    samples = parity.load_samples(dataset, split)
    if not samples:
        raise ValueError("empty evaluation split")
    parity.attach_truth(samples)
    if not all(s["readable"] for s in samples):
        raise ValueError("unreadable holdout; do not silently skip it")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    primary = ort.InferenceSession(str(baseline_path), options, providers=["CPUExecutionProvider"])
    auxiliary = ort.InferenceSession(str(coco_path), options, providers=["CPUExecutionProvider"])
    if primary.get_outputs()[0].shape[1] != 5 or auxiliary.get_outputs()[0].shape[1] != 84:
        raise ValueError("expected single-class baseline and raw 80-class COCO auxiliary")
    names = ast.literal_eval(auxiliary.get_modelmeta().custom_metadata_map.get("names", "{}"))
    if names.get(COCO_KNIFE_INDEX) != "knife":
        raise ValueError("auxiliary metadata does not identify COCO class 43 as knife")
    view = CocoKnifeView(auxiliary)

    def one(sample):
        frame = parity.dashboard_frame(sample["image"])
        return {**sample, "image": str(sample["image"]), "label": str(sample["label"]),
                "baseline_predictions": parity.run_model(primary, frame, parity.model_input_size(primary)),
                "auxiliary_predictions": parity.run_model(view, frame, parity.model_input_size(view))}

    with ThreadPoolExecutor(max_workers=workers) as pool:
        inferred = list(pool.map(one, samples))
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps({"key": key, "samples": inferred}), encoding="utf-8")
    return inferred, key


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--split", choices=("val", "test"), required=True)
    parser.add_argument("--baseline-model", type=Path, default=Path("public/models/knife/model.onnx"))
    parser.add_argument("--coco-model", type=Path, default=Path("public/models/coco/model.onnx"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--val-report", type=Path, help="required locked VAL report for TEST; no test sweep")
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    if args.out.exists() or not 1 <= args.workers <= 4:
        parser.error("preserve existing reports and use 1..4 workers")
    manifest_path = args.dataset / "split_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    leakage = parity.leakage_check(manifest, args.split)
    if not leakage["clean"]:
        parser.error("evaluation split leaks fine-tuning provenance; do not infer it")
    locked = None
    if args.split == "test":
        if args.val_report is None:
            parser.error("TEST requires a qualifying locked VAL report")
        locked = json.loads(args.val_report.read_text(encoding="utf-8"))
        expected_models = {"baseline": digest(args.baseline_model), "coco": digest(args.coco_model)}
        if (locked["split"] != "val" or not locked["eligible_for_research_test"]
                or locked["key"]["models"] != expected_models
                or locked["key"]["evaluator_sha256"] != digest(Path(__file__))
                or locked["key"]["parity_sha256"] != digest(Path(parity.__file__))
                or locked["key"].get("dataset_manifest_sha256") != digest(manifest_path)):
            parser.error("VAL lock is ineligible or model/evaluator/dataset provenance changed")
    samples, key = predictions(args.dataset, args.split, args.baseline_model, args.coco_model, args.workers, args.cache)
    auxiliary_threshold = choose_threshold(samples) if locked is None else locked["auxiliary_threshold"]
    baseline, ensemble = score(samples, None), score(samples, auxiliary_threshold)
    checks = research_checks(baseline, ensemble)
    eligible = leakage["clean"] and auxiliary_threshold is not None and all(checks.values())
    report = {"split": args.split, "key": key, "policy": POLICY, "baseline_threshold": BASELINE_THRESHOLD,
              "auxiliary_threshold": auxiliary_threshold, "baseline": baseline, "ensemble": ensemble,
              "research_checks": checks, "eligible_for_research_test": eligible if args.split == "val" else None,
              "public_ensemble_verdict": "PUBLIC_ENSEMBLE_BETTER" if eligible else "NOT_QUALIFIED",
              "legacy_standalone_gate": parity.gate(baseline, ensemble), "leakage": leakage,
              "val_report_sha256": digest(args.val_report) if locked is not None else None,
              "production_changed": False, "camera_accuracy_verified": False,
              "note": "VAL is development data and includes COCO pretraining overlap; TEST is locked, no sweep. Ensemble gate differs from the unchanged standalone gate."}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=1), encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("split", "auxiliary_threshold", "research_checks", "public_ensemble_verdict",
                                          "legacy_standalone_gate", "production_changed")}))


if __name__ == "__main__":
    main()
