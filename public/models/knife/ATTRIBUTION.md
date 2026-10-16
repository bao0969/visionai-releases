# Data sources and licences for the current knife model (S3 trial, 2026-10-16)

S3 = equal-weight average ("model soup") of two YOLO11s512 knife checkpoints with the same architecture:
the v4 student (distilled from a clean-initialized YOLO11m teacher, SHA 07b6efbf...) and the plan-B fine-tune
of it (hard negatives + ground-truth-masked distillation from the same teacher, SHA e0a64c51...).
Current ONNX SHA-256: `9ed7faf983838056b2d073a067f7e137496d5af0c6b345f4bb99d3e120462f03`. Threshold 0.35.

OWNER TRIAL, NOT A QUALIFIED RELEASE. Development evidence only, on a validation split used many times:
at 0.35 S3 finds 244/263 knife images with 18/1197 negative images boxed, against v4's 230/263 and 18/1197.
Under the pre-registered rule (threshold = first grid value with <=2% negatives boxed) it scored 246/263 with
20/1197 and did not qualify. It has never been measured on a fresh holdout or the owner's camera.
The previous v4 asset (SHA 8dc1f5ed...) stays recorded in reports/knife-v4/.

The exported Ultralytics model records AGPL-3.0 in its metadata. Model metadata and the source image/annotation
licences are separate records. Training data is the v4 TRAIN split (S3's B member excludes 46 TRAIN negatives
that visual review found to contain knives or to be unsure):

- **od-weapon-knife-detection**: CC BY-SA 4.0 (ari-dasci/OD-WeaponDetection, University of Granada)
- **od-weapon-sohas**: CC BY-SA 4.0 (ari-dasci/OD-WeaponDetection, University of Granada)
- **open-images-v7**: Annotations CC BY 4.0; images listed by Open Images as CC BY 2.0
- **COCO2017 train2017**: annotation licence CC BY 4.0; per-image Flickr licence metadata retained; 153
  NoDerivs records excluded from the added cohort before freezing. Initialization uses official
  COCO-pretrained Ultralytics YOLO11 weights.

CC BY-SA 4.0 sources require attribution and may require sharing adapted material under the same licence. Check
whether that applies to trained weights before shipping them commercially.
