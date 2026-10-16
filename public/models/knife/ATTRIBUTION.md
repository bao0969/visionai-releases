# Data sources and licences for the current knife model (v4, 2026-10-16)

YOLO11s512 student, distilled from a clean-initialized YOLO11m teacher. Current
ONNX SHA-256: `8dc1f5edb28e448fa79f19870a6a8d77c2f7e88e207c8572857b906beab9a33e`.
Its validation-selected threshold is0.35. The owner requested this interim
release with the measured2.27% false-image rate still disclosed; see
`reports/knife-v4/README.md`. The research qualification remains NOT_QUALIFIED.

The exported Ultralytics model records AGPL-3.0 in its metadata. Model metadata
and the source image/annotation licences are separate records.

- **od-weapon-knife-detection**: CC BY-SA 4.0 (ari-dasci/OD-WeaponDetection, University of Granada)
- **od-weapon-sohas**: CC BY-SA 4.0 (ari-dasci/OD-WeaponDetection, University of Granada)
- **open-images-v7**: Annotations CC BY 4.0; images listed by Open Images as CC BY 2.0
- **COCO2017 train2017**: annotation licence CC BY4.0; the added TRAIN cohort
  retains per-image Flickr licence metadata. The v4 preparation excludes153
  NoDerivs records from that added cohort before freezing;893 remain. Model
  initialization uses official COCO-pretrained Ultralytics YOLO11 weights.

CC BY-SA 4.0 sources require attribution and may require sharing adapted material under the same licence. Check whether that applies to trained weights before shipping them commercially.
