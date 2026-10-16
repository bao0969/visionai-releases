"""Train a bounded public knife candidate; no camera access or model promotion."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import time
from pathlib import Path


def write_progress(path: Path, payload: dict) -> None:
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload, indent=2, allow_nan=False), encoding="utf-8")
    temporary.replace(path)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--epochs", type=int, default=4)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--workers", type=int, default=0, help="Data loader processes (0..8); zero loads in the main process")
    parser.add_argument("--device", choices=("cpu", "0"), default="cpu", help="CPU or first local CUDA GPU")
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--freeze", type=int, default=10, help="Backbone modules frozen; zero fine-tunes all layers")
    parser.add_argument("--base-model", choices=("yolo11n", "yolo11s"), default="yolo11n",
                        help="Official Ultralytics initialization when no local checkpoint is supplied")
    parser.add_argument("--checkpoint", type=Path, help="trusted local single-class knife checkpoint; default official YOLO11n")
    parser.add_argument("--learning-rate", type=float, default=None,
                        help="Default: 0.0001 with --freeze 0, otherwise 0.001; repeat the original rate on resume")
    parser.add_argument("--resume", action="store_true", help="resume this run's last.pt with its saved training settings")
    args = parser.parse_args(argv)
    if args.learning_rate is None:
        args.learning_rate = 0.0001 if args.freeze == 0 else 0.001
    # Ultralytics interprets a relative project beneath its own runs directory.
    # Pin every path before handing it to the trainer or saving resume settings.
    args.dataset = args.dataset.resolve()
    args.out = args.out.resolve()
    if args.checkpoint is not None:
        args.checkpoint = args.checkpoint.resolve()
    if not 1 <= args.epochs <= 20 or not 1 <= args.threads <= 6:
        parser.error("epochs must be 1..20 and threads 1..6")
    if not 0 <= args.workers <= 8:
        parser.error("workers must be 0..8")
    if not 1 <= args.batch_size <= 8 or not 0 <= args.freeze <= 10:
        parser.error("batch-size must be 1..8 and freeze 0..10")
    if args.checkpoint is not None and args.base_model != "yolo11n":
        parser.error("--base-model cannot override a local checkpoint")
    if not 0 < args.learning_rate <= 0.01:
        parser.error("learning-rate must be in (0,0.01]")
    if args.checkpoint is not None and not args.checkpoint.is_file():
        parser.error("local checkpoint does not exist")
    if args.out.exists() and not args.resume:
        parser.error("preserve existing runs; choose a new output directory")
    if args.resume and (not (args.out / "fit/weights/last.pt").is_file() or args.checkpoint is not None):
        parser.error("resume requires this run's last.pt; do not supply a different base checkpoint")
    manifest = json.loads((args.dataset / "split_manifest.json").read_text(encoding="utf-8"))
    if manifest.get("private_camera_images_used") != 0 or manifest.get("synthetic_images_used") != 0:
        parser.error("this run must use the audited public-only pilot")
    if manifest.get("classes") != ["knife"] or manifest.get("protected_original_val_test_images", 0) <= 0:
        parser.error("missing single-class or protected-holdout audit")
    args.out.mkdir(parents=True, exist_ok=args.resume)
    progress = args.out / "progress.json"
    started = time.perf_counter()
    common = {"experiment": "public-knife-pilot", "production_changed": False,
              "base_checkpoint": str(args.checkpoint) if args.checkpoint else f"official Ultralytics {args.base_model}",
              "device": args.device, "batch_size": args.batch_size, "freeze": args.freeze,
              "learning_rate": args.learning_rate, "workers": args.workers,
              "private_camera_images_used": 0, "dataset_summary": manifest["summary"],
              "scope": "pilot only; benchmark required before promotion"}
    manifest_digest = hashlib.sha256((args.dataset / "split_manifest.json").read_bytes()).hexdigest()
    previous_elapsed = 0.0
    if args.resume:
        previous = json.loads(progress.read_text(encoding="utf-8"))
        if previous.get("status") == "TRAINED_NOT_PROMOTED":
            parser.error("run is already complete; evaluate/export it instead of resuming")
        if previous.get("dataset_manifest_sha256") not in (None, manifest_digest):
            parser.error("resume dataset manifest differs from this run's recorded SHA-256")
        common["base_checkpoint"] = previous["base_checkpoint"]
        previous_elapsed = float(previous.get("elapsed_seconds", 0))
        common["resume_checkpoint_sha256"] = hashlib.sha256((args.out / "fit/weights/last.pt").read_bytes()).hexdigest()
        # Re-check actual dataset bytes after an interrupted process; cached
        # labels or unchanged filenames alone do not establish integrity.
        from training.prepare_knife_public_pilot import audit_records, source_path, validate_labels

        audit_records(manifest["records"])
        for row in manifest["records"]:
            if hashlib.sha256(source_path(args.dataset, row["image"]).read_bytes()).hexdigest() != row["sha256"]:
                parser.error("resume dataset image differs from its audited SHA-256")
            validate_labels(source_path(args.dataset, row["label"]).read_text(encoding="utf-8"), row["boxes"])
    common["dataset_manifest_sha256"] = manifest_digest
    os.environ["OMP_NUM_THREADS"] = str(args.threads)
    os.environ["MKL_NUM_THREADS"] = str(args.threads)
    try:
        import torch
        import ultralytics
        from ultralytics import YOLO
        from training.knife_initialization import CheckpointCompatibleKnifeTrainer

        if args.device == "0" and not torch.cuda.is_available():
            raise ValueError("CUDA GPU requested but unavailable; refusing silent CPU fallback")
        torch.set_num_threads(args.threads)
        torch.set_num_interop_threads(1)
        write_progress(progress, {**common, "status": "LOADING_BASE_CHECKPOINT", "epochs": args.epochs})
        # Download only the standard Ultralytics asset; never execute a repo's
        # custom model or training code. Keep model files out of Git.
        model_path = args.out / "fit/weights/last.pt" if args.resume else args.checkpoint or args.out / f"{args.base_model}.pt"
        model = YOLO(str(model_path))
        common.update({"torch_version": torch.__version__, "ultralytics_version": ultralytics.__version__,
                       "initial_checkpoint_sha256": hashlib.sha256(model_path.read_bytes()).hexdigest(),
                       "initialization_policy": "preserve_checkpoint_sppf_activation",
                       "gpu_name": torch.cuda.get_device_name(0) if args.device == "0" else None})
        if (args.resume or args.checkpoint is not None) and list(model.names.values()) not in (["knife"], ["Dao"]):
            raise ValueError("local warm start must be a single-class knife model")
        if args.resume:
            saved = model.ckpt["train_args"]
            if (Path(saved["data"]).resolve() != (args.dataset / "data.yaml").resolve()
                    or saved["epochs"] != args.epochs or saved["lr0"] != args.learning_rate
                    or str(saved["device"]) != args.device or saved["batch"] != args.batch_size
                    or saved["freeze"] != args.freeze
                    or Path(saved["save_dir"]).resolve() != (args.out / "fit").resolve()):
                raise ValueError("resume dataset, epoch target, learning rate, device, batch, freeze or output differs from saved settings")
            common["resumed_after_completed_epochs"] = model.ckpt["epoch"] + 1

        def epoch_done(trainer):
            values = {key: float(value) for key, value in trainer.metrics.items()}
            write_progress(progress, {**common, "status": "TRAINING", "completed_epochs": trainer.epoch + 1,
                                     "epochs": args.epochs, "elapsed_seconds": previous_elapsed + time.perf_counter() - started,
                                     "validation_metrics": values})

        model.add_callback("on_fit_epoch_end", epoch_done)
        def training_started(trainer):
            common["checkpoint_activation_transfer"] = getattr(trainer, "checkpoint_activation_transfer", None)
            write_progress(progress, {
                **common, "status": "TRAINING", "completed_epochs": trainer.start_epoch,
                "epochs": args.epochs, "elapsed_seconds": previous_elapsed + time.perf_counter() - started})

        model.add_callback("on_train_start", training_started)
        if args.resume:
            model.train(trainer=CheckpointCompatibleKnifeTrainer, resume=True, device=args.device, workers=args.workers)
        else:
            model.train(trainer=CheckpointCompatibleKnifeTrainer,
                        data=str(args.dataset / "data.yaml"), epochs=args.epochs, imgsz=512, batch=args.batch_size,
                        device=args.device, workers=args.workers, cache=False, freeze=args.freeze, optimizer="AdamW",
                        lr0=args.learning_rate, lrf=0.1, warmup_epochs=0.5, cos_lr=True, patience=args.epochs,
                        mosaic=0.3, close_mosaic=1, degrees=0.0, scale=0.35, translate=0.1,
                        fliplr=0.5, flipud=0.0, mixup=0.0, hsv_h=0.015, hsv_s=0.6, hsv_v=0.4,
                        amp=False, deterministic=True, seed=20261012, plots=False, save=True,
                        project=str(args.out), name="fit", exist_ok=False, verbose=False)
        write_progress(progress, {**common, "status": "TRAINED_NOT_PROMOTED", "epochs": args.epochs,
                                 "elapsed_seconds": previous_elapsed + time.perf_counter() - started,
                                 "checkpoint": str(args.out / "fit/weights/best.pt")})
    except Exception as exc:
        write_progress(progress, {**common, "status": "FAILED", "error": str(exc),
                                 "elapsed_seconds": previous_elapsed + time.perf_counter() - started})
        raise


if __name__ == "__main__":
    main()
