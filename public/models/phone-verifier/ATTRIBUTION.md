# Data sources and licences for the phone verifier (2026-10-16)

Five-class crop classifier (bill, card, other, phone, purse), YOLO11n-cls 128 px, fine-tuned from the official
Ultralytics `yolo11n-cls.pt` (sha256 c62d41bf9625777760018bf914d2e6cd472420ccd01706d97a61cb6c82502bd7).

The exported ONNX metadata records the model licence as **AGPL-3.0 License**
([Ultralytics licensing](https://ultralytics.com/license)). This model metadata
is recorded separately from the image and annotation licences below.

- **od-weapon-sohas**: CC BY-SA 4.0 (ari-dasci/OD-WeaponDetection, University of Granada). Only images in the
  project's TRAIN groups were used for training; VAL groups were used for selection; TEST groups were not opened.
- **COCO 2017 train2017**: annotations CC BY 4.0; only images whose Flickr licence permits commercial use
  (COCO licence ids 4-8: CC BY, CC BY-SA, CC BY-ND, no known copyright restrictions, US government work).
  Per-image licence and Flickr URL are recorded in the dataset manifest
  (`work/data/phone-verifier-20261016b/manifest.json`).

CC BY-SA 4.0 sources require attribution and may require sharing adapted material under the same licence. Check
whether that applies to trained weights before shipping them commercially.
