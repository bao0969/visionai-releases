"""VAL-only tile calibration, or one locked evaluation on a NEW public holdout.

The old TEST was already used. A new test manifest must link the development
manifest and list all protected prior samples; reuse of the old corpus fails.
"""
from __future__ import annotations

import argparse
import ast
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from training import evaluate_knife_candidates as parity
from training import knife_sliced_inference as sliced
from training.evaluate_knife_ensemble import CocoKnifeView, digest, research_checks
from training.knife_inference_provenance import inference_code, protected_training_view
from training.prepare_knife_public_pilot import source_path, validate_labels
from training.prepare_knife_v2_dataset import difference_hash


def fingerprint(dataset: Path, split: str) -> list:
    manifest = json.loads((dataset / "split_manifest.json").read_text(encoding="utf-8"))
    result = []
    for r in manifest["records"]:
        if r["split"] == split:
            image, label = source_path(dataset, r["image"]), source_path(dataset, r["label"])
            if digest(image) != r["sha256"]:
                raise ValueError("holdout image bytes changed")
            if not r.get("dhash") or difference_hash(image) != r["dhash"]:
                raise ValueError("holdout dHash is missing or differs from image bytes")
            validate_labels(label.read_text(encoding="utf-8"), r["boxes"])
            result.append([r["image"], digest(image), digest(label)])
    if not result:
        raise ValueError("empty holdout")
    return result


def validate_test_lock(manifest: dict, locked: dict, models: dict) -> None:
    if (locked.get("split") != "val" or not locked.get("eligible_for_new_public_test")
            or locked["key"]["models"] != models
            or locked["key"]["sliced_sha256"] != digest(Path(sliced.__file__))
            or locked["key"]["evaluator_sha256"] != digest(Path(__file__))
            or locked["key"]["parity_sha256"] != digest(Path(parity.__file__))
            or locked["key"].get("inference_code_lf_sha256") != inference_code()):
        raise ValueError("VAL lock is ineligible or model/code provenance changed")
    if (manifest.get("development_manifest_sha256") != locked["key"]["dataset_manifest_sha256"]
            or not manifest.get("protected_records")
            or manifest.get("protected_manifest_sha256") != locked["key"]["dataset_manifest_sha256"]):
        raise ValueError("NEW test must identify development corpus and protected prior records")
    # Bind the actual protected rows, not just a caller-supplied manifest hash.
    if digest_rows(manifest["protected_records"]) != locked["protected_records_sha256"]:
        raise ValueError("protected prior sample list changed")


def digest_rows(rows: list) -> str:
    import hashlib
    return hashlib.sha256(json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def infer(dataset: Path, split: str, primary_path: Path, coco_path: Path,
          workers: int, cache: Path, full_cache: Path | None) -> tuple[list, dict]:
    import onnxruntime as ort

    dataset = dataset.resolve()
    key = {"split": split, "dataset_manifest_sha256": digest(dataset / "split_manifest.json"),
           "models": {"baseline": digest(primary_path), "coco": digest(coco_path)},
           "sliced_sha256": digest(Path(sliced.__file__)), "evaluator_sha256": digest(Path(__file__)),
           "parity_sha256": digest(Path(parity.__file__)), "heldout_files": fingerprint(dataset, split),
           "inference_code_lf_sha256": inference_code(),
           "full_cache_sha256": digest(full_cache) if full_cache else None, "recipe": sliced.RECIPE}
    if cache.exists():
        stored = json.loads(cache.read_text(encoding="utf-8"))
        if stored["key"] != key:
            raise ValueError("prediction cache provenance changed; choose a new path")
        return stored["samples"], key
    samples = parity.load_samples(dataset, split)
    parity.attach_truth(samples)
    if not all(s["readable"] for s in samples):
        raise ValueError("unreadable image; do not silently skip")
    cached = None
    if full_cache:
        historical = json.loads(full_cache.read_text(encoding="utf-8"))
        for field in ("split", "dataset_manifest_sha256", "models", "parity_sha256", "heldout_files"):
            if historical["key"][field] != key[field]:
                raise ValueError(f"full-frame cache mismatch: {field}")
        if historical["key"]["selector"] != 43:
            raise ValueError("full-frame cache must expose only COCO knife class 43")
        cached = historical["samples"]
        if len(cached) != len(samples):
            raise ValueError("cached sample count changed")
        for new, old in zip(samples, cached, strict=True):
            if str(new["image"]) != old["image"] or new["truth"] != old["truth"]:
                raise ValueError("cached sample order or truth changed")
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    primary = None if cached else ort.InferenceSession(str(primary_path), options, providers=["CPUExecutionProvider"])
    raw = ort.InferenceSession(str(coco_path), options, providers=["CPUExecutionProvider"])
    names = ast.literal_eval(raw.get_modelmeta().custom_metadata_map.get("names", "{}"))
    if raw.get_outputs()[0].shape[1] != 84 or names.get(43) != "knife":
        raise ValueError("expected raw COCO80 model with knife class 43")
    if primary is not None and primary.get_outputs()[0].shape[1] != 5:
        raise ValueError("expected one-class knife baseline")
    view = CocoKnifeView(raw)

    def one(index):
        sample = samples[index]
        started = time.perf_counter()
        frame = parity.dashboard_frame(sample["image"])
        base = cached[index]["baseline_predictions"] if cached else parity.run_model(primary, frame, parity.model_input_size(primary))
        aux = cached[index]["auxiliary_predictions"] if cached else parity.run_model(view, frame, parity.model_input_size(view))
        tiles = sliced.tile_predictions(view, frame)
        return {**sample, "image": str(sample["image"]), "label": str(sample["label"]),
                "baseline_predictions": base, "auxiliary_predictions": aux, "tile_predictions": tiles,
                "inference_seconds": time.perf_counter() - started, "full_frame_cached": cached is not None}

    inferred = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for sample in pool.map(one, range(len(samples))):
            inferred.append(sample)
            if len(inferred) % 50 == 0:
                print(f"{split}: {len(inferred)}/{len(samples)}", flush=True)
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps({"key": key, "samples": inferred}), encoding="utf-8")
    return inferred, key


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--split", choices=("val", "test"), required=True)
    parser.add_argument("--baseline-model", type=Path, default=Path("public/models/knife/model.onnx"))
    parser.add_argument("--coco-model", type=Path, default=Path("public/models/coco/model.onnx"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--full-frame-cache", type=Path)
    parser.add_argument("--val-report", type=Path)
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    if args.out.exists() or not 1 <= args.workers <= 4:
        parser.error("preserve existing reports; use 1..4 workers")
    manifest = json.loads((args.dataset / "split_manifest.json").read_text(encoding="utf-8"))
    models = {"baseline": digest(args.baseline_model), "coco": digest(args.coco_model)}
    locked = None
    audit = manifest
    if args.split == "test":
        if args.val_report is None:
            parser.error("NEW test requires locked VAL report")
        locked = json.loads(args.val_report.read_text(encoding="utf-8"))
        validate_test_lock(manifest, locked, models)
        audit = {"records": manifest["records"] + protected_training_view(manifest["protected_records"])}
    leakage = parity.leakage_check(audit, args.split)
    if not leakage["clean"]:
        parser.error("holdout overlaps protected development/training samples")
    samples, key = infer(args.dataset, args.split, args.baseline_model, args.coco_model,
                         args.workers, args.cache, args.full_frame_cache)
    sweep = None
    if locked is None:
        threshold, baseline, sweep = sliced.select_on_val(samples)
    else:
        threshold = locked["tile_threshold"]
        baseline = parity.score_samples([{**s, "predictions": s["baseline_predictions"]} for s in samples], 0.20)
    full, candidate = sliced.score(samples, None), sliced.score(samples, threshold)
    checks = research_checks(baseline, candidate)
    qualified = all(checks.values())
    report = {"split": args.split, "key": key, "recipe": sliced.RECIPE, "tile_threshold": threshold,
              "baseline_threshold": 0.20, "auxiliary_threshold": sliced.FULL_THRESHOLD,
              "baseline": baseline, "full_frame_ensemble": full, "candidate": candidate,
              "research_checks": checks, "sweep": sweep, "leakage": leakage,
              "protected_records_sha256": digest_rows(manifest["records"]) if locked is None else locked["protected_records_sha256"],
              "eligible_for_new_public_test": qualified if locked is None else None,
              "public_verdict": "PUBLIC_SLICED_BETTER" if qualified else "NOT_QUALIFIED",
              "legacy_standalone_gate": parity.gate(baseline, candidate),
              "val_report_sha256": digest(args.val_report) if locked else None,
              "production_changed": False, "camera_accuracy_verified": False,
              "note": "VAL is development only; fresh TEST excludes every protected prior image/group and <=2-bit copy. COCO pretrained model selection is not claimed independent; no camera accuracy claim."}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=1), encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("split", "tile_threshold", "public_verdict", "research_checks")}))


if __name__ == "__main__":
    main()
