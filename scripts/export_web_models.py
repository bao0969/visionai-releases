"""Prepare the existing VisionAI ONNX exports for browser hosting.

Large models are saved with one external file per tensor so every static asset
stays below the hosting provider's per-file limit. The source .pt files are
never changed or removed.
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import os
import shutil
import stat
import tempfile
import uuid
from pathlib import Path

import onnx
from onnx.external_data_helper import convert_model_to_external_data


WEB_ROOT = Path(__file__).resolve().parents[1]
PROJECT_ROOT = WEB_ROOT.parent
SOURCE_ROOT = PROJECT_ROOT / "models"
OUTPUT_ROOT = WEB_ROOT / "public" / "models"

MODEL_CONFIG = {
    "phone": {
        "file": "phone_best.onnx",
        "sourceClasses": ["phone"],
        "classes": ["Điện thoại"],
        "threshold": 0.36,
        "inputSize": 640,
    },
    "posture": {
        "file": "posture_best.onnx",
        "sourceClasses": ["sitting", "standing"],
        "classes": ["Ngồi", "Đứng"],
        "threshold": 0.50,
        "inputSize": 640,
    },
    "phoneFallback": {
        "file": "phone_fallback_coco.onnx",
        "sourceClasses": [
            "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train",
            "truck", "boat", "traffic light", "fire hydrant", "stop sign",
            "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep",
            "cow", "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella",
            "handbag", "tie", "suitcase", "frisbee", "skis", "snowboard",
            "sports ball", "kite", "baseball bat", "baseball glove", "skateboard",
            "surfboard", "tennis racket", "bottle", "wine glass", "cup", "fork",
            "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
            "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair",
            "couch", "potted plant", "bed", "dining table", "toilet", "tv",
            "laptop", "mouse", "remote", "keyboard", "cell phone", "microwave",
            "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase",
            "scissors", "teddy bear", "hair drier", "toothbrush",
        ],
        "classes": [
            "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train",
            "truck", "boat", "traffic light", "fire hydrant", "stop sign",
            "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep",
            "cow", "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella",
            "handbag", "tie", "suitcase", "frisbee", "skis", "snowboard",
            "sports ball", "kite", "baseball bat", "baseball glove", "skateboard",
            "surfboard", "tennis racket", "bottle", "wine glass", "cup", "fork",
            "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
            "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair",
            "couch", "potted plant", "bed", "dining table", "toilet", "tv",
            "laptop", "mouse", "remote", "keyboard", "cell phone", "microwave",
            "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase",
            "scissors", "teddy bear", "hair drier", "toothbrush",
        ],
        "threshold": 0.10,
        "inputSize": 640,
    },
    "weapon": {
        "file": "weapon_best.onnx",
        "sourceClasses": [
            "Balaclava", "Gun", "Handgun", "Knife", "Person", "Punch", "Slap",
            "Violence", "Weapon Holding",
        ],
        "classes": [
            "Che mặt", "Súng", "Súng ngắn", "Dao", "Người", "Đấm", "Tát",
            "Bạo lực", "Cầm vũ khí",
        ],
        "threshold": 0.25,
        "inputSize": 480,
    },
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate_onnx_contract(source: Path, config: dict) -> None:
    """Fail the build when a newly exported model no longer matches browser decoding."""
    model = onnx.load_model(source, load_external_data=False)
    metadata = {item.key: item.value for item in model.metadata_props}
    if metadata.get("task") != "detect":
        raise RuntimeError(f"{source.name}: expected detect task")
    try:
        raw_names = ast.literal_eval(metadata["names"])
        source_classes = [raw_names[index] for index in range(len(raw_names))]
    except (KeyError, ValueError, SyntaxError, TypeError) as exc:
        raise RuntimeError(f"{source.name}: invalid class metadata") from exc
    if source_classes != config["sourceClasses"]:
        raise RuntimeError(
            f"{source.name}: class order changed: {source_classes!r}"
        )

    dimensions = [dim.dim_value for dim in model.graph.input[0].type.tensor_type.shape.dim]
    expected_size = config["inputSize"]
    if dimensions != [1, 3, expected_size, expected_size]:
        raise RuntimeError(f"{source.name}: unexpected input shape {dimensions!r}")

    output_dimensions = [
        dim.dim_value for dim in model.graph.output[0].type.tensor_type.shape.dim
    ]
    if len(output_dimensions) != 3 or output_dimensions[1] != 4 + len(source_classes):
        raise RuntimeError(f"{source.name}: unexpected output shape {output_dimensions!r}")


def _is_reparse_point(path: Path) -> bool:
    metadata = path.lstat()
    attributes = getattr(metadata, "st_file_attributes", 0)
    return path.is_symlink() or bool(
        attributes & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
    )


def _absolute_without_resolving(path: Path) -> Path:
    return Path(os.path.abspath(os.fspath(path)))


def _assert_no_linked_components(root: Path, target: Path) -> None:
    """Reject symlinks, junctions and nested mount points before any deletion."""
    root = _absolute_without_resolving(root)
    target = _absolute_without_resolving(target)
    try:
        relative = target.relative_to(root)
    except ValueError as exc:
        raise RuntimeError(f"Path escapes trusted web root: {target}") from exc
    cursor = root
    paths = [cursor]
    for part in relative.parts:
        cursor = cursor / part
        paths.append(cursor)
    for candidate in paths:
        if candidate.exists() or candidate.is_symlink():
            if _is_reparse_point(candidate):
                raise RuntimeError(f"Refusing linked/reparse path component: {candidate}")
            try:
                nested_mount = candidate != root and candidate.is_mount()
            except NotImplementedError:
                nested_mount = False
            if nested_mount:
                raise RuntimeError(f"Refusing nested mount point: {candidate}")


def ensure_output_root_safe() -> Path:
    """Create/return a real output directory that remains inside WEB_ROOT."""
    web_root = _absolute_without_resolving(WEB_ROOT)
    output_root = _absolute_without_resolving(OUTPUT_ROOT)
    if not web_root.is_dir():
        raise RuntimeError(f"Web root does not exist: {web_root}")
    _assert_no_linked_components(web_root, output_root)
    output_root.mkdir(parents=True, exist_ok=True)
    _assert_no_linked_components(web_root, output_root)
    resolved_web_root = web_root.resolve(strict=True)
    resolved_output_root = output_root.resolve(strict=True)
    try:
        resolved_output_root.relative_to(resolved_web_root)
    except ValueError as exc:
        raise RuntimeError(f"Output root resolves outside web root: {output_root}") from exc
    return output_root


def reset_generated_directory(target_dir: Path) -> None:
    """Remove only a real generated-model child directory, never a link/junction."""
    output_root = ensure_output_root_safe()
    target_dir = _absolute_without_resolving(target_dir)
    if target_dir.parent != output_root:
        raise RuntimeError(f"Unsafe generated model target: {target_dir}")
    if target_dir.exists():
        _assert_no_linked_components(output_root, target_dir)
        if _is_reparse_point(target_dir):
            raise RuntimeError(f"Refusing linked generated model target: {target_dir}")
        target_dir.resolve(strict=True).relative_to(output_root.resolve(strict=True))
        shutil.rmtree(target_dir)


def _build_model_directory(source: Path, target_dir: Path, key: str, config: dict) -> dict:
    """Build and fully hash one browser model inside a fresh staging directory."""
    target = target_dir / "model.onnx"
    external_files: list[str] = []

    if source.stat().st_size <= 24 * 1024 * 1024:
        shutil.copy2(source, target)
    else:
        model = onnx.load_model(source, load_external_data=True)
        convert_model_to_external_data(
            model,
            all_tensors_to_one_file=False,
            size_threshold=1024,
            convert_attribute=False,
        )
        onnx.save_model(model, target)
        external_files = sorted(
            item.name for item in target_dir.iterdir() if item.is_file() and item.name != "model.onnx"
        )

    too_large = [item for item in target_dir.iterdir() if item.stat().st_size > 25 * 1024 * 1024]
    if too_large:
        raise RuntimeError(f"Static asset limit exceeded: {too_large}")

    external_data = [
        {
            "path": name,
            "url": f"/models/{key}/{name}",
            "bytes": (target_dir / name).stat().st_size,
            "sha256": sha256_file(target_dir / name),
        }
        for name in external_files
    ]
    return {
        "url": f"/models/{key}/model.onnx",
        "bytes": target.stat().st_size,
        "sha256": sha256_file(target),
        "externalData": external_data,
        "classes": config["classes"],
        "threshold": config["threshold"],
        "inputSize": config["inputSize"],
    }


def _atomic_replace_generated_directory(staging_dir: Path, target_dir: Path) -> None:
    """Swap a verified staging directory into place and roll back on any failure."""
    output_root = ensure_output_root_safe()
    staging_dir = _absolute_without_resolving(staging_dir)
    target_dir = _absolute_without_resolving(target_dir)
    if staging_dir.parent != output_root or target_dir.parent != output_root:
        raise RuntimeError("Generated model swap is outside the output root")
    _assert_no_linked_components(output_root, staging_dir)
    if target_dir.exists() or target_dir.is_symlink():
        _assert_no_linked_components(output_root, target_dir)
        if _is_reparse_point(target_dir):
            raise RuntimeError(f"Refusing linked generated model target: {target_dir}")

    backup_dir = output_root / f".{target_dir.name}.backup-{uuid.uuid4().hex}"
    old_moved = False
    try:
        if target_dir.exists():
            os.replace(target_dir, backup_dir)
            old_moved = True
        os.replace(staging_dir, target_dir)
    except Exception:
        if old_moved and backup_dir.exists() and not target_dir.exists():
            os.replace(backup_dir, target_dir)
        raise
    if backup_dir.exists():
        reset_generated_directory(backup_dir)


def save_for_web(key: str, config: dict) -> dict:
    source = SOURCE_ROOT / config["file"]
    if not source.is_file():
        raise FileNotFoundError(f"Missing ONNX export: {source}")
    validate_onnx_contract(source, config)

    output_root = ensure_output_root_safe()
    target_dir = output_root / key
    staging_dir = Path(tempfile.mkdtemp(prefix=f".{key}.staging-", dir=output_root))
    try:
        manifest_entry = _build_model_directory(source, staging_dir, key, config)
        _atomic_replace_generated_directory(staging_dir, target_dir)
        return manifest_entry
    except Exception:
        if staging_dir.exists():
            reset_generated_directory(staging_dir)
        raise


def _atomic_write_manifest(manifest_path: Path, manifest: dict) -> None:
    output_root = ensure_output_root_safe()
    manifest_path = _absolute_without_resolving(manifest_path)
    if manifest_path.parent != output_root:
        raise RuntimeError("Manifest path is outside the model output root")
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=".manifest-", suffix=".tmp", dir=output_root
    )
    os.close(descriptor)
    temporary_path = Path(temporary_name)
    try:
        temporary_path.write_text(
            json.dumps(manifest, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        os.replace(temporary_path, manifest_path)
    finally:
        if temporary_path.exists():
            temporary_path.unlink()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--models",
        nargs="+",
        choices=sorted(MODEL_CONFIG),
        default=list(MODEL_CONFIG),
        help="Only regenerate selected browser models (defaults to all).",
    )
    args = parser.parse_args()
    output_root = ensure_output_root_safe()
    manifest_path = output_root / "manifest.json"
    selected = set(args.models)
    if selected != set(MODEL_CONFIG) and manifest_path.is_file():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    else:
        manifest = {}
    for key, config in MODEL_CONFIG.items():
        if key in selected:
            manifest[key] = save_for_web(key, config)
    missing = set(MODEL_CONFIG) - set(manifest)
    if missing:
        raise RuntimeError(f"Manifest is incomplete: {sorted(missing)}")
    manifest = {key: manifest[key] for key in MODEL_CONFIG}
    _atomic_write_manifest(manifest_path, manifest)
    print(json.dumps({key: len(value["externalData"]) for key, value in manifest.items()}))


if __name__ == "__main__":
    main()
