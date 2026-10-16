# Fixed-pair exploratory knife replay

This is a new development diagnostic on repeatedly used VAL v4, adapted after
the A/B/soup results and Claude's disclosed additional diagnostic. The pair and
threshold had already been observed. It is not an independent holdout, a
retrospective win under the original soup registration, or a release gate.
The owner authorized autonomous technical work; Claude proposed comparing S3
and v4 at0.35 and Codex accepted that direction. Claude's independent review of
the new evidence-helper implementation remains pending in the collaboration
log; no additional Claude CLI review is claimed.

| Fixed model, threshold0.35 | Positive images found | Negative images with boxes | Box TP/FP/FN |
|---|---:|---:|---:|
| v4 | 230/263 (87.45%) | 18/1197 (1.50%) | 232/39/48 |
| S3 = mean(v4,B) | 244/263 (92.78%) | 18/1197 (1.50%) | 246/48/34 |

The equal false-image count does not mean identical false detections; S3 also
has more false-positive boxes. Paired records show15 newly found positive
images and1 lost relative to v4;14 negative false images are shared, with4
removed and4 newly introduced by S3. These are development observations, not measured
company-camera accuracy. At replay freeze production was v4; during integration Claude shipped S3 as an
owner-requested unqualified trial in20646e4. The original v4 TEST still has
22/970 false images and remains **NOT_QUALIFIED** under the registered2%cap.
No old TEST image/label payload, old result, threshold, or training run changed.

The CPU replay saved every image's hashes, group, coordinate dimensions, ground
truth and complete decoded predictions above0.10 after NMS. A standalone
standard-library implementation reloaded the exact hashed evidence and
independently rematched IoU>=0.5, reproducing the evaluator's image/box totals.
Its pair comparison rejects changed/missing identities, labels and coordinates.
Raw evidence is retained locally rather than added to the repository.

| Artifact | SHA-256 |
|---|---|
| Frozen exploratory plan | c992dc83bb58ce5e844a333d39136c36ebb6407ac6f43339f50ceb277bf27345 |
| v4 ONNX | 8dc1f5edb28e448fa79f19870a6a8d77c2f7e88e207c8572857b906beab9a33e |
| S3 ONNX | 9ed7faf983838056b2d073a067f7e137496d5af0c6b345f4bb99d3e120462f03 |
| v4 raw evidence | 414ff368160269583ca1159a8b5a0051f348084df9ca438799a41ac98231d460 |
| S3 raw evidence | 2ab985b1cbe6131b43991aac4e4996d789a4a24cd7b3faea50262d37d619d3b6 |

Local location: `work/runs/codex-pair-development-replay-20261016/` relative to
the chat workspace, including `plan.json`, `run.log` and `evidence-run/` with
the create-once claim, both raw evidence files and `result.json`.

Model soup construction was checked separately on CPU: all499 state tensors
per candidate agree with the registered equal means after half conversion
(418 floating tensors,81 integer buffers, including162 averaged BN buffers),
and source/soup architectures and activation classes match. This verifies the
implemented construction; it does not establish that averaging BN statistics
is optimal or justify changing that frozen experiment after seeing results.

Before a qualified model release, the next task is admission of a new source/recording
challenge with verified labels and negatives, freezing the comparison before
model inference, and verifying actual browser latency/alert behavior. The
currently reviewed public-camera sample has63 images from one context and no
verified negatives; it cannot qualify deployment.

The exact S3 trial asset also passed an actual in-app-browser smoke of the
production WASM knife worker with live COCO on the staged13.77s public clip:
19 accepted scans, P50/P95434/670ms, zero stale frames/errors/restarts, and a
knife-holder danger event at5.533s with the unchanged1200ms hold. Receipt SHA
is recorded in the local outputs alongside the raw browser receipt. This is
runtime/alert evidence on development video; it does not measure independent
camera accuracy or external alert delivery.
