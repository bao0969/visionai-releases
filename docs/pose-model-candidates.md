# Pose model candidates for VisionAI

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](./measurement-status.md).

Ngày: 2026-08-27

Đây là research record, không phải tuyên bố model đã tốt hơn production.

## Production baseline

COCO person detector + bbox aspect-ratio heuristic (`inferCoarsePosture`). Không có keypoint, unknown state, per-track temporal posture hoặc benchmark dataset.

## Candidate A: MediaPipe Pose Landmarker (ưu tiên thử nghiệm đầu tiên)

- Official browser support via MediaPipe Tasks Vision.
- Video/live-stream modes.
- 33 landmarks, gồm shoulder/elbow/wrist/hip/knee/ankle/heel/foot-index; output image coordinates và world landmarks.
- Chạy local browser CPU/GPU; phù hợp privacy architecture.
- Apache 2.0 ecosystem is materially easier for this project than AGPL deployment.
- Risk: camera giám sát có nhiều người và góc overhead/wide-angle khác với fitness/front-facing use; vendor benchmark không thay thế camera-specific test.
- Integration proposal: optional lazy-loaded shadow adapter; production heuristic remains authoritative until independent test metrics win.

## Candidate B: YOLO11n-pose ONNX

- 17 COCO-style keypoints and ONNX export path.
- Existing project already uses ONNX Runtime Web/WebGPU/WASM, so runtime integration may be architecturally consistent.
- Published vendor figures (not our measurements) suggest the nano pose model is the appropriate size tier to benchmark first.
- Major risk: Ultralytics models/code use AGPL/commercial licensing conditions. Do not add binary to production before legal/license decision.
- Browser WebGPU compatibility/export opset must be validated on the actual application CSP/runtime.

## Candidate C: MoveNet

- 17 2D keypoints, lightweight variants.
- Browser ecosystem usually relies on TensorFlow.js, adding a second runtime stack alongside ONNX Runtime.
- That increases download, memory and maintenance cost. Keep as benchmark candidate, not default.

## Required benchmark before promotion

1. Camera-specific labeled test set split by recording/session, never adjacent frames across splits.
2. Per-class posture metrics: standing, sitting, bending, squatting, transitioning, unknown/occluded.
3. Slices: center/edge, near/medium/far, occluded/non-occluded, day/night/low-light.
4. Baseline bbox heuristic vs each pose candidate on exactly the same independent test set.
5. Runtime: p50/p95 inference latency, displayed/AI FPS, browser memory, dropped video frames; WebGPU and WASM.
6. Shadow mode only until accuracy/F1/false alarms improve and latency remains acceptable.

## Skeleton classification requirements

Posture must use visible/confident joints and geometry, not bbox ratio alone:

- shoulder-midpoint to hip-midpoint direction;
- hip-knee and knee-ankle vectors;
- knee/hip joint angles;
- normalized torso/leg lengths;
- left/right visibility agreement;
- `UNKNOWN` when required keypoints are absent/low-confidence;
- per-track temporal state machine with hysteresis/majority window.

## Status

- Model selected for first experiment: MediaPipe Pose Landmarker Lite.
- Binary downloaded: NO.
- Integrated: NO.
- Benchmarked on VisionAI camera data: NO.
- Promoted to production: NO.

Reason: P0 dataset/evaluation/feedback infrastructure must exist first, as required by the task.

Sources consulted:

- Google MediaPipe Pose Landmarker official guide: https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker
- Ultralytics pose task docs: https://docs.ultralytics.com/tasks/pose
- Ultralytics YOLO11 docs/model card: https://docs.ultralytics.com/models/yolo11 and https://huggingface.co/Ultralytics/YOLO11

Vendor numbers are not VisionAI benchmark evidence.
