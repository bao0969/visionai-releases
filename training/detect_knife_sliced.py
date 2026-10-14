"""Use a measured sliced knife profile on a local image, with no live alerts."""
from __future__ import annotations

import argparse
import ast
import json
import time
from pathlib import Path

from training import evaluate_knife_candidates as parity
from training import knife_sliced_inference as sliced
from training.evaluate_knife_ensemble import CocoKnifeView, digest, fuse
from training.knife_inference_provenance import inference_code


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", type=Path, required=True)
    parser.add_argument("--profile", type=Path, required=True)
    parser.add_argument("--baseline-model", type=Path, default=Path("public/models/knife/model.onnx"))
    parser.add_argument("--coco-model", type=Path, default=Path("public/models/coco/model.onnx"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--preview", type=Path)
    parser.add_argument("--research", action="store_true", help="allow an explicitly development-only profile")
    args = parser.parse_args()
    if not args.image.is_file() or args.out.exists() or (args.preview and args.preview.exists()):
        parser.error("local image required; preserve existing outputs")
    profile = json.loads(args.profile.read_text(encoding="utf-8"))
    qualified = profile.get("split") == "test" and profile.get("public_verdict") == "PUBLIC_SLICED_BETTER"
    if not qualified and not args.research:
        parser.error("profile has no qualifying fresh public TEST result; use --research for development only")
    models = {"baseline": digest(args.baseline_model), "coco": digest(args.coco_model)}
    code_matches = (profile["runtime_code_lf_sha256"] == inference_code()
                    if "runtime_code_lf_sha256" in profile else
                    profile["key"]["sliced_sha256"] == digest(Path(sliced.__file__)) and
                    profile["key"]["parity_sha256"] == digest(Path(parity.__file__)))
    if (profile["key"]["models"] != models or not code_matches
            or profile["baseline_threshold"] != 0.20 or profile["auxiliary_threshold"] != sliced.FULL_THRESHOLD
            or profile["recipe"] != sliced.RECIPE):
        parser.error("models, thresholds or inference recipe differ from the measured profile")
    threshold = profile["tile_threshold"]
    if threshold is not None and threshold not in sliced.TILE_THRESHOLDS:
        parser.error("invalid tile threshold")
    frame = parity.dashboard_frame(args.image)
    if frame is None:
        parser.error("image cannot be decoded")
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    primary = ort.InferenceSession(str(args.baseline_model), options, providers=["CPUExecutionProvider"])
    raw = ort.InferenceSession(str(args.coco_model), options, providers=["CPUExecutionProvider"])
    if primary.get_outputs()[0].shape[1] != 5 or raw.get_outputs()[0].shape[1] != 84:
        parser.error("expected single-class baseline and raw COCO80 auxiliary")
    if ast.literal_eval(raw.get_modelmeta().custom_metadata_map.get("names", "{}")).get(43) != "knife":
        parser.error("COCO class 43 must be knife")
    view = CocoKnifeView(raw)
    started = time.perf_counter()
    base = parity.run_model(primary, frame, parity.model_input_size(primary))
    aux = parity.run_model(view, frame, parity.model_input_size(view))
    tiles = sliced.tile_predictions(view, frame) if threshold is not None else []
    elapsed = time.perf_counter() - started
    base_keys = {(tuple(b), s) for b, s in base if s >= 0.20}
    full_keys = {(tuple(b), s) for b, s in fuse(base, aux, sliced.FULL_THRESHOLD)}
    boxes = sliced.combine({"baseline_predictions": base, "auxiliary_predictions": aux,
                            "tile_predictions": tiles}, threshold)
    detections = [{"box_xyxy": b, "score": s,
                   "source": "knife-v2" if (tuple(b), s) in base_keys else
                   "coco-full" if (tuple(b), s) in full_keys else "coco-tile"} for b, s in boxes]
    report = {"image": str(args.image.resolve()), "image_sha256": digest(args.image), "models": models,
              "profile_sha256": digest(args.profile), "recipe": sliced.RECIPE,
              "frame_size": [frame.shape[1], frame.shape[0]], "coordinate_space": "resized pixels, max width 960",
              "thresholds": {"knife-v2": 0.20, "coco-full": sliced.FULL_THRESHOLD, "coco-tile": threshold},
              "detections": detections, "inference_seconds": elapsed, "qualified_public_test": qualified,
              "camera_accuracy_verified": False, "production_changed": False, "alerts_enabled": False}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    if args.preview:
        import cv2
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        from matplotlib.patches import Rectangle

        colors = {"knife-v2": "deepskyblue", "coco-full": "orange", "coco-tile": "magenta"}
        fig, ax = plt.subplots(figsize=(10, 7))
        ax.imshow(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
        for row in detections:
            x1, y1, x2, y2 = row["box_xyxy"]
            color = colors[row["source"]]
            ax.add_patch(Rectangle((x1, y1), x2 - x1, y2 - y1, fill=False, edgecolor=color, linewidth=2))
            ax.text(x1, max(0, y1 - 4), f"{row['source']} {row['score']:.2f}", color=color,
                    fontsize=9, bbox={"facecolor": "black", "alpha": .7})
        ax.axis("off")
        ax.set_title("Offline knife candidates; selected illustration, camera accuracy unverified")
        args.preview.parent.mkdir(parents=True, exist_ok=True)
        fig.savefig(args.preview, dpi=130, bbox_inches="tight")
        plt.close(fig)
    print(json.dumps({"detections": len(detections), "inference_seconds": elapsed, "alerts_enabled": False}))


if __name__ == "__main__":
    main()
