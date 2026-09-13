# temporal_lr_v2 Production Audit

> **TÀI LIỆU LỊCH SỬ — mô tả trạng thái trước 13/09/2026.** Phần mô tả lỗi vẫn đúng về mặt lịch sử, nhưng phần mô tả code và số liệu có thể không còn khớp với repo hiện tại. Trạng thái đo lường hiện tại: [docs/measurement-status.md](../docs/measurement-status.md).

Date: 2026-09-04. Decision: **DO NOT DEPLOY** for production punching.
The checkpoint and reported benchmark are internally reproducible, but the
training domain and missing production preprocessing contract make its metrics
insufficient evidence for CCTV punching recognition.

## Input and preprocessing contract

- Source pose extractor: `training/extract_pose.py`.
- Pose model: MediaPipe `pose_landmarker_lite.task`, SHA-256
  `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`.
- Per frame: 33 MediaPipe landmarks × `[x, y, z, visibility]` = 132 values.
- MediaPipe settings: VIDEO mode, up to 4 poses; pose detection/presence/tracking
  confidence all 0.5.
- Sequence builder: `training/build_sequences.py`.
- Expected sequence: exactly 32 frames at source FPS (KTH is 25 FPS), therefore
  about 1.28 seconds. Training stride was 16 frames. Windows with pose coverage
  below 0.3 are dropped. Missing-pose frames inside an accepted window are all
  zeros.
- **Critical limitation:** sequence building always picks `frame.people[0]` and
  stamps `track_id: 0`. It never associates MediaPipe detections to a person
  tracker. Every training sequence is single-person; multiple-person and track
  switching are outside the learned/tested contract.
- Classifier features (`training/train_temporal_classifier.py:featurize`): for
  each of the 132 dimensions, concatenate temporal mean, temporal standard
  deviation, and mean absolute frame-to-frame delta = 396 features.
- Standardization: `(X - mu) / sigma`; `mu` and `sigma` learned on train only
  and embedded in checkpoint. Classifier is 4-way multinomial logistic
  regression (`W` shape 396×4, bias length 4), trained for 500 epochs with
  learning rate 0.05 and L2 1e-3.
- Checkpoint SHA-256:
  `416b159b75bcef85d9e37476dcaf435e2b731cc81b40adcb70258e5e8077a427`.

## Class mapping

| Source KTH label | Candidate class |
|---|---|
| boxing | punching |
| handclapping, handwaving | hard-negatives |
| jogging, running | running |
| walking | walking |

This mapping is acceptable for a lab **candidate benchmark**, but boxing is not
an adequate proxy for production punching/fighting in office CCTV. Dataset
metadata explicitly warns that boxing is staged and must not be called real
fighting.

## Provenance and license

- 100% of all 12,627 generated windows come from KTH Actions.
- 599 source videos, 25 people, 160×120 pixels, 25 FPS, staged outdoor lab
  action clips.
- Source metadata says “Free for research use, KTH Royal Institute of
  Technology.” This is not evidence of unrestricted commercial redistribution
  rights. License scope must be resolved before production distribution.
- Source records are marked `review_status: unreviewed_public_dataset`.
- No CCTV, office, Imou, low-light, occlusion, multi-person, or adversarial
  hard-negative footage exists in train/validation/test.

## Split and leakage audit

- Split manifest: seed `visionai-v1`; source clips train=408, val=95, test=96.
- Split is by `person_id`: train=17 persons, val=4, test=4; verified intersection
  of person IDs is empty for all three split pairs.
- Split manifest says duplicates_removed=0 and leakage_check=PASSED.
- Generated windows overlap within each source clip (32-frame window, stride
  16), but because source clips/person IDs do not cross splits, overlapping
  windows do not create direct train/test leakage.
- Residual leakage/domain risks: all conditions are from one small staged
  dataset; same recording protocol/background and action-performance style
  span the dataset. Independent-person split prevents identity leakage but does
  not prove generalization to CCTV.

## Metrics and reproducibility

- Test benchmark has 2,013 windows.
- At threshold 0.30 (best reported punching F1): precision 0.9357, recall 0.7339,
  F1 0.8226, FP=22, FN=116.
- At threshold 0.40: precision 0.9589, recall 0.6950, F1 0.8059, FP=13, FN=133.
- At threshold 0.50: precision 0.9692, recall 0.6491, F1 0.7775, FP=9, FN=153.
- The committed evaluation was rerun against the committed checkpoint and
  sequence/split files. Generated `model-evaluation.json` is byte-identical to
  the committed report (SHA-256 for both:
  `8556a7327b31affe7c3add4070ed2dcc8131c906340ac6a747498f127421e5ef`).
- These numbers are therefore reproducible **for KTH windows only**. They are
  not a production baseline for real punching on CCTV.

## Production contract gap

Production currently has no MediaPipe package, browser/Electron pose runtime,
or per-track 33-landmark extractor. Its `posture` ONNX model is the shared COCO
box detector followed by a bbox aspect-ratio rule; it is not a pose model and
cannot produce this classifier’s 132-value frame input. A JSON logistic
checkpoint alone cannot be integrated correctly without adding and validating
a pose runtime, matching coordinate semantics, per-track association, sequence
buffering, missing-pose handling, latency/resource behavior, and cleanup.

The requested tests (positive punching, non-punching arm movement, multiple
persons, track switching, transient movement, reset/cleanup) cannot honestly
validate model behavior because the candidate was never trained or tested on
multiple persons/track switches and no production pose inference path exists.
Unit tests could only feed synthetic keypoints, which would test glue code—not
production accuracy—and would violate the requirement not to force a PASS.

## Verdict

**BLOCKED / NOT DEPLOYED.** The checkpoint math, class mapping, and KTH benchmark
are internally valid. Provenance, domain validity, production preprocessing,
multi-person tracking, and redistribution-license evidence are insufficient for
production punching. No threshold/smoothing/minimum-duration tuning can repair
a missing pose input contract or prove CCTV generalization.

Before reconsidering deployment, require:

1. an approved production pose runtime producing the exact 33×4 MediaPipe
   landmark contract per person;
2. per-track sequence assembly verified under crossings/occlusion/ID switches;
3. human-reviewed CCTV punching and confuser clips, split by person/session;
4. performance benchmark on target desktop hardware;
5. clarified KTH license suitability for the intended distribution.

Until then punching is explicit `unavailable`; it does not fall back to the
missing nine-class weapon model and emits no alert/event.
