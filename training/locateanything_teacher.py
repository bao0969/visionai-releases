#!/usr/bin/env python
"""Generate research-only LocateAnything teacher proposals for VisionAI.

The output is deliberately *not* ground truth. It is a proposal queue for
training-data review only and must not be fed into the golden CCTV evaluator as
human truth.
"""
from __future__ import annotations

import argparse
import json
import platform
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

MODEL_ID = "nvidia/LocateAnything-3B"
MODEL_LICENSE = "NVIDIA non-commercial research license"

VISIONAI_QUERIES: dict[str, str] = {
    "person": "person",
    "cell_phone": "cell phone",
    "knife": "knife",
    "sitting": "person sitting",
    "standing": "person standing",
    "using_phone": "person actively using or looking at a mobile phone",
    "holding_knife": "person holding a knife",
}

PRESETS: dict[str, tuple[str, ...]] = {
    "objects": ("person", "cell_phone", "knife"),
    "behaviors": ("sitting", "standing", "using_phone", "holding_knife"),
    "visionai": tuple(VISIONAI_QUERIES),
}

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
BOX_RE = re.compile(r"<box><(\d+)><(\d+)><(\d+)><(\d+)></box>")


@dataclass(frozen=True)
class TeacherQuery:
    label: str
    phrase: str

    @property
    def prompt(self) -> str:
        return build_grounding_prompt(self.phrase)


def build_grounding_prompt(phrase: str) -> str:
    """Build NVIDIA's documented multi-instance grounding prompt."""
    phrase = phrase.strip()
    if not phrase:
        raise ValueError("phrase must not be empty")
    return f"Locate all the instances that match the following description: {phrase}."


def parse_boxes(answer: str, image_width: int, image_height: int) -> list[dict]:
    """Parse LocateAnything box tokens into normalized and pixel coordinates.

    LocateAnything documents coordinates as integer values in [0, 1000].
    Out-of-range values are clamped, while inverted/degenerate boxes are
    rejected. The tool intentionally does not invent confidence scores.
    """
    if image_width <= 0 or image_height <= 0:
        raise ValueError("image dimensions must be positive")

    boxes: list[dict] = []
    for match in BOX_RE.finditer(answer or ""):
        raw = [int(group) for group in match.groups()]
        coords = [min(1000, max(0, value)) for value in raw]
        x1, y1, x2, y2 = coords
        if x2 <= x1 or y2 <= y1:
            continue
        boxes.append(
            {
                "normalized_1000": coords,
                "bbox": [
                    x1 / 1000.0 * image_width,
                    y1 / 1000.0 * image_height,
                    x2 / 1000.0 * image_width,
                    y2 / 1000.0 * image_height,
                ],
            }
        )
    return boxes


def parse_custom_query(value: str) -> TeacherQuery:
    """Parse ``label=phrase`` from --query."""
    if "=" not in value:
        raise argparse.ArgumentTypeError("--query must use label=phrase")
    label, phrase = value.split("=", 1)
    label = label.strip()
    phrase = phrase.strip()
    if not label or not phrase:
        raise argparse.ArgumentTypeError("--query requires non-empty label and phrase")
    return TeacherQuery(label=label, phrase=phrase)


def resolve_queries(preset: str, custom: Iterable[TeacherQuery]) -> list[TeacherQuery]:
    custom = list(custom)
    if custom:
        seen: set[str] = set()
        result: list[TeacherQuery] = []
        for query in custom:
            if query.label in seen:
                raise ValueError(f"duplicate teacher query label: {query.label}")
            seen.add(query.label)
            result.append(query)
        return result

    return [TeacherQuery(label, VISIONAI_QUERIES[label]) for label in PRESETS[preset]]


def load_jsonl(path: Path) -> list[dict]:
    records: list[dict] = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            record = json.loads(line)
        except json.JSONDecodeError as exc:
            raise ValueError(f"invalid JSON at {path}:{line_number}: {exc}") from exc
        if not isinstance(record, dict):
            raise ValueError(f"expected object at {path}:{line_number}")
        records.append(record)
    return records


def _already_written(path: Path) -> set[str]:
    if not path.exists():
        return set()
    return {
        str(record["sample_id"])
        for record in load_jsonl(path)
        if record.get("sample_id") is not None
    }


def _load_frame(candidate: dict):
    """Load an image or a timestamped video frame as a PIL image."""
    try:
        from PIL import Image
    except ImportError as exc:  # pragma: no cover - optional inference path
        raise RuntimeError(
            "Pillow is required; install training/requirements-locateanything.txt"
        ) from exc

    media_value = candidate.get("media_path")
    if not media_value:
        raise ValueError(f"candidate {candidate.get('sample_id', '<unknown>')} has no media_path")
    media_path = Path(media_value)
    if not media_path.exists():
        raise FileNotFoundError(f"media not found: {media_path}")

    if media_path.suffix.lower() in IMAGE_EXTENSIONS:
        return Image.open(media_path).convert("RGB")

    try:
        import cv2
    except ImportError as exc:  # pragma: no cover - optional inference path
        raise RuntimeError("opencv-python-headless is required for video inputs") from exc

    cap = cv2.VideoCapture(str(media_path))
    if not cap.isOpened():
        raise ValueError(f"cannot open video: {media_path}")
    try:
        timestamp_ms = float(candidate.get("timestamp_ms", 0))
        cap.set(cv2.CAP_PROP_POS_MSEC, timestamp_ms)
        ok, frame = cap.read()
        if not ok or frame is None:
            raise ValueError(
                f"cannot decode {media_path} at {timestamp_ms:.0f} ms for "
                f"sample {candidate.get('sample_id', '<unknown>')}"
            )
        frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        return Image.fromarray(frame)
    finally:
        cap.release()


def _validate_runtime(device: str, allow_unsupported_hardware: bool):
    """Protect the GTX-1650/Windows workstation from accidental heavy runs."""
    try:
        import torch
    except ImportError as exc:  # pragma: no cover - optional inference path
        raise RuntimeError(
            "PyTorch is required and must be installed for the host CUDA version"
        ) from exc

    problems: list[str] = []
    if platform.system() != "Linux":
        problems.append("NVIDIA documents Linux as the supported OS")

    if device.startswith("cuda"):
        if not torch.cuda.is_available():
            problems.append("CUDA is not available")
        else:
            index = 0
            if ":" in device:
                try:
                    index = int(device.split(":", 1)[1])
                except ValueError as exc:
                    raise ValueError(f"invalid CUDA device: {device}") from exc
            name = torch.cuda.get_device_name(index)
            major, minor = torch.cuda.get_device_capability(index)
            if major < 8:
                problems.append(
                    f"GPU {name} has compute capability {major}.{minor}; "
                    "Ampere-or-newer is the supported target"
                )
    else:
        problems.append("CPU inference is not a supported/recommended LocateAnything deployment")

    if problems and not allow_unsupported_hardware:
        raise RuntimeError(
            "LocateAnything teacher runtime refused: "
            + "; ".join(problems)
            + ". Use a Linux Ampere-or-newer GPU, or pass "
            "--allow-unsupported-hardware only for deliberate experiments."
        )
    return torch


class LocateAnythingTeacher:
    """Stateful worker based on NVIDIA's documented Transformers example."""

    def __init__(
        self,
        model_id: str,
        device: str,
        dtype_name: str,
        generation_mode: str,
        max_new_tokens: int,
        allow_unsupported_hardware: bool,
    ) -> None:
        torch = _validate_runtime(device, allow_unsupported_hardware)
        try:
            from transformers import AutoModel, AutoProcessor, AutoTokenizer
        except ImportError as exc:  # pragma: no cover - optional inference path
            raise RuntimeError(
                "transformers is required; install training/requirements-locateanything.txt"
            ) from exc

        dtype_map = {
            "bfloat16": torch.bfloat16,
            "float16": torch.float16,
            "float32": torch.float32,
        }
        self.torch = torch
        self.device = device
        self.dtype = dtype_map[dtype_name]
        self.generation_mode = generation_mode
        self.max_new_tokens = max_new_tokens
        self.tokenizer = AutoTokenizer.from_pretrained(model_id, trust_remote_code=True)
        self.processor = AutoProcessor.from_pretrained(model_id, trust_remote_code=True)
        self.model = AutoModel.from_pretrained(
            model_id,
            torch_dtype=self.dtype,
            trust_remote_code=True,
        ).to(device).eval()

    def predict(self, image, prompt: str) -> str:  # pragma: no cover - GPU path
        messages = [
            {
                "role": "user",
                "content": [
                    {"type": "image", "image": image},
                    {"type": "text", "text": prompt},
                ],
            }
        ]
        text = self.processor.py_apply_chat_template(
            messages, tokenize=False, add_generation_prompt=True
        )
        images, videos = self.processor.process_vision_info(messages)
        inputs = self.processor(
            text=[text], images=images, videos=videos, return_tensors="pt"
        ).to(self.device)
        pixel_values = inputs["pixel_values"].to(self.dtype)
        image_grid_hws = inputs.get("image_grid_hws", None)

        with self.torch.no_grad():
            response = self.model.generate(
                pixel_values=pixel_values,
                input_ids=inputs["input_ids"],
                attention_mask=inputs["attention_mask"],
                image_grid_hws=image_grid_hws,
                tokenizer=self.tokenizer,
                max_new_tokens=self.max_new_tokens,
                use_cache=True,
                generation_mode=self.generation_mode,
                temperature=0.1,
                do_sample=False,
                repetition_penalty=1.1,
                verbose=False,
            )

        answer = response[0] if isinstance(response, tuple) else response
        if isinstance(answer, str):
            return answer
        try:
            return self.tokenizer.decode(answer, skip_special_tokens=False)
        except Exception:
            return str(answer)


def make_teacher_record(candidate: dict, proposals: list[dict], *, model_id: str) -> dict:
    """Create a proposal record without changing/creating ground truth fields."""
    return {
        "schema_version": "visionai-teacher-proposal-v1",
        "sample_id": candidate.get("sample_id"),
        "session_id": candidate.get("session_id"),
        "video_id": candidate.get("video_id"),
        "media_path": candidate.get("media_path"),
        "timestamp_ms": candidate.get("timestamp_ms"),
        "camera": candidate.get("camera", {}),
        "source_candidate": candidate,
        "teacher": {
            "model": model_id,
            "license": MODEL_LICENSE,
            "usage_scope": "research/training-data proposal only",
            "not_ground_truth": True,
            "review_required": True,
            "confidence_available": False,
            "generated_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "proposals": proposals,
        },
    }


def _dry_run_summary(
    candidates: list[dict], queries: list[TeacherQuery], limit: int | None
) -> dict:
    selected = candidates[:limit] if limit is not None else candidates
    return {
        "status": "DRY_RUN",
        "model": MODEL_ID,
        "candidate_count": len(selected),
        "query_count_per_candidate": len(queries),
        "total_inference_calls": len(selected) * len(queries),
        "queries": [
            {"label": q.label, "phrase": q.phrase, "prompt": q.prompt}
            for q in queries
        ],
        "note": "No model was loaded and no output labels were written.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidates", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--model", default=MODEL_ID)
    parser.add_argument("--preset", choices=sorted(PRESETS), default="visionai")
    parser.add_argument(
        "--query",
        action="append",
        type=parse_custom_query,
        default=[],
        metavar="LABEL=PHRASE",
        help="Repeatable custom query; when present it replaces --preset.",
    )
    parser.add_argument("--device", default="cuda")
    parser.add_argument(
        "--dtype", choices=["bfloat16", "float16", "float32"], default="bfloat16"
    )
    parser.add_argument(
        "--generation-mode", choices=["fast", "slow", "hybrid"], default="hybrid"
    )
    parser.add_argument("--max-new-tokens", type=int, default=2048)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--allow-unsupported-hardware", action="store_true")
    args = parser.parse_args()

    if not args.candidates.exists():
        raise SystemExit(f"Candidates file not found: {args.candidates}")
    if args.limit is not None and args.limit <= 0:
        raise SystemExit("--limit must be positive")
    if args.max_new_tokens <= 0:
        raise SystemExit("--max-new-tokens must be positive")

    candidates = load_jsonl(args.candidates)
    queries = resolve_queries(args.preset, args.query)
    if args.dry_run:
        print(
            json.dumps(
                _dry_run_summary(candidates, queries, args.limit),
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0

    selected = candidates[: args.limit] if args.limit is not None else candidates
    completed = _already_written(args.out) if args.resume else set()
    if completed:
        selected = [c for c in selected if str(c.get("sample_id")) not in completed]

    args.out.parent.mkdir(parents=True, exist_ok=True)
    worker = LocateAnythingTeacher(
        model_id=args.model,
        device=args.device,
        dtype_name=args.dtype,
        generation_mode=args.generation_mode,
        max_new_tokens=args.max_new_tokens,
        allow_unsupported_hardware=args.allow_unsupported_hardware,
    )

    written = 0
    inference_calls = 0
    failures = 0
    mode = "a" if args.resume else "w"
    with args.out.open(mode, encoding="utf-8") as out_f:
        for index, candidate in enumerate(selected, 1):
            sample_id = str(candidate.get("sample_id", f"sample-{index}"))
            try:
                image = _load_frame(candidate)
                width, height = image.size
                proposals: list[dict] = []
                for query in queries:
                    answer = worker.predict(image, query.prompt)
                    inference_calls += 1
                    boxes = parse_boxes(answer, width, height)
                    proposals.append(
                        {
                            "label": query.label,
                            "phrase": query.phrase,
                            "prompt": query.prompt,
                            "boxes": boxes,
                            "box_count": len(boxes),
                            "raw_answer": answer,
                            "confidence": None,
                        }
                    )

                out_f.write(
                    json.dumps(
                        make_teacher_record(candidate, proposals, model_id=args.model),
                        ensure_ascii=False,
                    )
                    + "\n"
                )
                out_f.flush()
                written += 1
                box_count = sum(p["box_count"] for p in proposals)
                print(f"[{index}/{len(selected)}] {sample_id}: wrote {box_count} boxes")
            except Exception as exc:
                failures += 1
                print(f"[{index}/{len(selected)}] {sample_id}: ERROR: {exc}")

    print(
        json.dumps(
            {
                "status": "DONE" if failures == 0 else "DONE_WITH_ERRORS",
                "model": args.model,
                "records_written": written,
                "failed_records": failures,
                "inference_calls": inference_calls,
                "output": str(args.out),
                "ground_truth_written": False,
                "next_step": "human review for training use; keep golden labels independent/blinded",
            },
            ensure_ascii=False,
        )
    )
    return 0 if failures == 0 else 2


if __name__ == "__main__":
    raise SystemExit(main())
