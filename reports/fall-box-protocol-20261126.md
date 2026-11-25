# Fall candidate v2 (skeleton + person box) — pre-registered clean test

Written and committed **before** any UB-SuitFall frame was run through a pose
model, the detector or the candidate. Branch `claude/optimistic-pascal-e6fk3v`
only; nothing here goes to `main`, the desktop app or production, and no real
alert is sent. Earlier protocol and results: `reports/fall-sealed-protocol-20261125.md`,
`reports/fall-sealed-20261125.md` (that sealed test is opened and is not reused
as a clean test).

## Candidate (frozen)

- Code: `training/fall_box_candidate.py` at the commit that adds this file.
- Inputs per tracked person, 3 s windows at the browser's ~3 Hz pose cadence:
  the action-shadow skeleton features (`training/pose_action_features.py`), a
  skeleton-present flag, and 14 person-box features from the shipped COCO
  detector (`public/models/coco/model.onnx`, YOLO26s, threshold 0.35,
  letterbox 640, `training/extract_person_boxes.py`).
- Model: scikit-learn 1.7.2 `HistGradientBoostingClassifier`, fall vs
  everything else, own-track windows, 3 cadence draws + mirror, deliberate
  lie-down windows weighted x5. Trained on the sealed-protocol **train** split
  only (CAUCAFall, GMDCSA-24, SPHAR subset, Running Posture, Shreeya train).
- Saved model `reports/fall-box-20261126/model.pkl`,
  sha256 `a139af3932791f13eb05f2b72041453ed6e6420ee6d17fd069c7b60ad05f0a42`;
  `evaluate` refuses a model with another hash.
- **Locked threshold 0.8808565506525631** (`reports/fall-box-20261126/lock.json`):
  the smallest threshold leaving at most 2% of the 325 validation non-fall
  clips with any window above it. Event rule: a fall event is raised at the end
  time of the first window (any tracked person) with P(fall) above the threshold.
- Validation at the lock (the only numbers used for any choice):

| Validation | Falls caught | Timely (onset −0.5 s … +3 s) | Early | False clips |
|---|---:|---:|---:|---:|
| All | 54/73 (74.0%) | 54/71 | 0 | 6/325 (1.8%) |
| GMDCSA-24 | 32/36 | 32/36 | 0 | 5/42 (lying down, exercise) |
| CAUCAFall | 13/20 | 13/20 | 0 | 1/20 (kneel) |
| Shreeya | 9/17 | 9/15 | 0 | – |
| SPHAR, Running Posture | – | – | – | 0/263 |

  For comparison, the shipped runtime `ba9fcdb` scores 40/73 with 3/325 false
  on the same validation split (exact TS replay).

The validation result is below the goal (> 90%); the clean test is run anyway
so the gap is measured on unseen people, cameras and a suit that changes how
people move, not guessed.

## Clean test: UB-SuitFall (Zenodo record 23884437)

- Licence CC BY-NC-SA 4.0: **evaluation only**, never training, threshold
  choice or feature design. Media stays out of git
  (`datasets/external/ubsuitfall/`, `.gitignore`).
- Content: 2 subjects wearing an age-simulation suit, 5 fall types and 5
  activities of daily living (walking, standing, sitting, picking up, lying
  down), 3 trials each, filmed by CCTV-A (frontal) and CCTV-B (lateral), 1080p
  30 fps, with per-camera fall start / impact / end frame labels.
- Unit: one recording of one camera. Expected 60 fall recordings and 48 ADL
  recordings (the counts actually found are reported; nothing is dropped
  except recordings whose video cannot be decoded, which are listed).
- Zip md5 (checked before use): S01_CCTV-A `65d0fef0eeb529dbbe1c9d8fdedd7965`,
  S01_CCTV-B `4d60b2947d7d5a8daa908deb1ba73b85`, S02_CCTV-A
  `64c97269833ee93fb96af7e3c150e205`, S02_CCTV-B `294a8d08974bed266535b28fbef30547`.
- Preprocessing is the same as for training/validation: poses with
  `training/extract_clip_poses.py --fps 3`, boxes with
  `training/extract_person_boxes.py`, cadence draw 0, no mirror.

## Metrics (fixed now)

- **Recall**: fall recordings with at least one fall event / all fall
  recordings. A recording without any skeleton or box counts as missed.
- **Timely 3 s**: first fall event in [labelled fall start − 0.5 s, fall start
  + 3 s], using the label of that camera. **Early**: first event before fall
  start − 0.5 s (counts as a false alarm in the narrative, not as a catch).
- **False-alarm rate**: ADL recordings with any fall event / all ADL recordings.
- Reported overall, per camera angle (CCTV-A frontal, CCTV-B lateral), per
  subject, per fall type and per ADL activity (sitting and lying down are the
  activities the owner asked to separate from falls).
- Goal: recall > 90% (at least 55/60) **and** false alarms < 2% (0/48). With 48
  ADL recordings one false recording is already 2.1%.

## Rules

1. The threshold, model, features and event rule above are not changed after
   the first UB-SuitFall run. The test is run once; the output JSON and this
   protocol are committed together with the report.
2. Any later idea is developed on validation and, if it is to be measured on
   UB-SuitFall, is reported as "not clean" beside these numbers.
3. A pass would still not reach users without Codex's integration, a TS
   runtime port with parity against `fall_box_candidate.py`, and measured
   comparison in the desktop build (AGENTS.md).
