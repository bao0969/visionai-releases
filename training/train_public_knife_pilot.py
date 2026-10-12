"""Train a bounded public knife candidate; no camera access or model promotion."""
from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path


def write_progress(path: Path, payload: dict) -> None:
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload, indent=2, allow_nan=False), encoding="utf-8")
    temporary.replace(path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--epochs", type=int, default=4)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--checkpoint", type=Path, help="trusted local single-class knife checkpoint; default official YOLO11n")
    parser.add_argument("--learning-rate", type=float, default=0.001)
    args = parser.parse_args()
    if not 1 <= args.epochs <= 20 or not 1 <= args.threads <= 6:
        parser.error("epochs must be 1..20 and threads 1..6")
    if not 0 < args.learning_rate <= 0.01:
        parser.error("learning-rate must be in (0,0.01]")
    if args.checkpoint is not None and not args.checkpoint.is_file():
        parser.error("local checkpoint does not exist")
    if args.out.exists():
        parser.error("preserve existing runs; choose a new output directory")
    manifest = json.loads((args.dataset / "split_manifest.json").read_text(encoding="utf-8"))
    if manifest.get("private_camera_images_used") != 0 or manifest.get("synthetic_images_used") != 0:
        parser.error("this run must use the audited public-only pilot")
    if manifest.get("classes") != ["knife"] or manifest.get("protected_original_val_test_images", 0) <= 0:
        parser.error("missing single-class or protected-holdout audit")
    args.out.mkdir(parents=True)
    progress = args.out / "progress.json"
    started = time.perf_counter()
    common = {"experiment": "public-knife-frozen-backbone-pilot", "production_changed": False,
              "base_checkpoint": str(args.checkpoint) if args.checkpoint else "official Ultralytics YOLO11n",
              "private_camera_images_used": 0, "dataset_summary": manifest["summary"],
              "scope": "pilot only; benchmark required before promotion"}
    os.environ["OMP_NUM_THREADS"] = str(args.threads)
    os.environ["MKL_NUM_THREADS"] = str(args.threads)
    try:
        import torch
        from ultralytics import YOLO

        torch.set_num_threads(args.threads)
        torch.set_num_interop_threads(1)
        write_progress(progress, {**common, "status": "LOADING_BASE_CHECKPOINT", "epochs": args.epochs})
        # Download only the standard Ultralytics asset; never execute a repo's
        # custom model or training code. Keep model files out of Git.
        model = YOLO(str(args.checkpoint or args.out / "yolo11n.pt"))
        if args.checkpoint is not None and list(model.names.values()) not in (["knife"], ["Dao"]):
            raise ValueError("local warm start must be a single-class knife model")

        def epoch_done(trainer):
            values = {key: float(value) for key, value in trainer.metrics.items()}
            write_progress(progress, {**common, "status": "TRAINING", "completed_epochs": trainer.epoch + 1,
                                     "epochs": args.epochs, "elapsed_seconds": time.perf_counter() - started,
                                     "validation_metrics": values})

        model.add_callback("on_fit_epoch_end", epoch_done)
        model.train(data=str(args.dataset / "data.yaml"), epochs=args.epochs, imgsz=512, batch=4,
                    device="cpu", workers=0, cache=False, freeze=10, optimizer="AdamW",
                    lr0=args.learning_rate, lrf=0.1, warmup_epochs=0.5, cos_lr=True, patience=args.epochs,
                    mosaic=0.3, close_mosaic=1, degrees=30.0, scale=0.35, translate=0.1,
                    fliplr=0.5, flipud=0.0, mixup=0.0, hsv_h=0.015, hsv_s=0.6, hsv_v=0.4,
                    amp=False, deterministic=True, seed=20261012, plots=False, save=True,
                    project=str(args.out), name="fit", exist_ok=False, verbose=False)
        write_progress(progress, {**common, "status": "TRAINED_NOT_PROMOTED", "epochs": args.epochs,
                                 "elapsed_seconds": time.perf_counter() - started,
                                 "checkpoint": str(args.out / "fit/weights/best.pt")})
    except Exception as exc:
        write_progress(progress, {**common, "status": "FAILED", "error": str(exc),
                                 "elapsed_seconds": time.perf_counter() - started})
        raise


if __name__ == "__main__":
    main()
