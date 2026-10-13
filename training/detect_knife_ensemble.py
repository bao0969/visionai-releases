"""Run the evaluated knife ensemble on a local image; no camera or alerts."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from training.evaluate_knife_ensemble import BASELINE_THRESHOLD, CocoKnifeView, digest, fuse
from training import evaluate_knife_candidates as parity


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", type=Path, required=True)
    parser.add_argument("--profile", type=Path, required=True, help="locked evaluated ensemble report")
    parser.add_argument("--baseline-model", type=Path, default=Path("public/models/knife/model.onnx"))
    parser.add_argument("--coco-model", type=Path, default=Path("public/models/coco/model.onnx"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--preview", type=Path, help="optional annotated research figure PNG")
    parser.add_argument("--research", action="store_true", help="explicitly permit a development-only profile")
    args = parser.parse_args()
    if not args.image.is_file() or args.out.exists() or (args.preview is not None and args.preview.exists()):
        parser.error("local image required; preserve existing outputs")
    profile = json.loads(args.profile.read_text(encoding="utf-8"))
    qualified_test = profile["split"] == "test" and profile["public_ensemble_verdict"] == "PUBLIC_ENSEMBLE_BETTER"
    if not qualified_test and not args.research:
        parser.error("profile has no qualifying TEST result; use --research for an explicitly unvalidated demo")
    expected = {"baseline": digest(args.baseline_model), "coco": digest(args.coco_model)}
    if profile["key"]["models"] != expected or profile["baseline_threshold"] != BASELINE_THRESHOLD:
        parser.error("model/threshold provenance differs from the evaluated profile")
    frame = parity.dashboard_frame(args.image)
    if frame is None:
        parser.error("image cannot be decoded")
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    primary = ort.InferenceSession(str(args.baseline_model), options, providers=["CPUExecutionProvider"])
    view = CocoKnifeView(ort.InferenceSession(str(args.coco_model), options, providers=["CPUExecutionProvider"]))
    baseline = parity.run_model(primary, frame, parity.model_input_size(primary))
    auxiliary = parity.run_model(view, frame, parity.model_input_size(view))
    primary_keys = {(tuple(box), score) for box, score in baseline if score >= BASELINE_THRESHOLD}
    results = [{"box_xyxy": box, "score": score,
                "source": "knife-v2" if (tuple(box), score) in primary_keys else "coco-knife"}
               for box, score in fuse(baseline, auxiliary, profile["auxiliary_threshold"])]
    report = {"image": str(args.image.resolve()), "image_sha256": digest(args.image),
              "frame_size": [frame.shape[1], frame.shape[0]], "coordinate_space": "resized image pixels, max width 960",
              "detections": results, "models": expected, "profile_sha256": digest(args.profile),
              "thresholds": {"knife-v2": BASELINE_THRESHOLD, "coco-knife": profile["auxiliary_threshold"]},
              "qualified_public_test": qualified_test, "camera_accuracy_verified": False,
              "alerts_enabled": False, "production_changed": False}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    if args.preview is not None:
        import cv2
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        from matplotlib.patches import Rectangle

        fig, ax = plt.subplots(figsize=(10, 7))
        ax.imshow(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
        for r in results:
            x1, y1, x2, y2 = r["box_xyxy"]
            color = "deepskyblue" if r["source"] == "knife-v2" else "orange"
            ax.add_patch(Rectangle((x1, y1), x2 - x1, y2 - y1, fill=False, edgecolor=color, linewidth=2))
            ax.text(x1, max(0, y1 - 5), f"Knife candidate: {r['source']} {r['score']:.2f}",
                    color=color, fontsize=9, bbox={"facecolor": "black", "alpha": 0.7})
        ax.set_title("Offline knife candidates on a public image; camera accuracy unverified")
        ax.axis("off")
        args.preview.parent.mkdir(parents=True, exist_ok=True)
        fig.savefig(args.preview, dpi=130, bbox_inches="tight")
        plt.close(fig)
    print(json.dumps({"detections": len(results), "out": str(args.out), "alerts_enabled": False}))


if __name__ == "__main__":
    main()
