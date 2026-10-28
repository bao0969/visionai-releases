# Pose action candidate: danger and normal actions from skeletons

Started 2026-10-28 at the owner's request to train more recognition data for
dangerous and normal actions. It is an **offline candidate**: nothing here is
loaded by the dashboard, no `BehaviorKind` is added, and punching, fighting,
slapping and holding_weapon stay fail-closed. Results:
`reports/pose-action-candidate-20261028.md`.

## Why skeletons

The dashboard already runs MediaPipe Pose Full in the browser (posture). A
classifier over the same 33 joints adds no second video model to the phone or
PC and needs only a few hundred floats per window. The extractor uses the shipped
`public/models/pose/pose_landmarker_full.task` and refuses any other file.

## Pipeline

```text
public clip -> behavior-dataset/<label>/ + manifests/<source>.jsonl   (ingest_*.py)
            -> MediaPipe Full, 10 Hz, up to two people, slot tracking  (extract_clip_poses.py)
            -> 3 s windows, per-second body-unit and two-person features (pose_action_features.py)
            -> logistic regression / gradient boosting, chosen on val  (train_pose_action.py)
```

Since 2026-10-28 the same features run in the dashboard as a counting-only
shadow (`docs/action-shadow.md`). That model is trained with `--cadence browser`,
which thins every 10 Hz skeleton track to the pose worker's 0.33-0.6 s spacing,
and exported with `--export public/models/action-shadow/model.json --fixture
tests/fixtures/action-shadow-parity.json`; after a retrain update the size and
hash in `app/pose-assets.ts`.

Classes: `fighting` (punch, kick, push) and `falling` are the danger classes;
`walking`, `running`, `sitting_down`, `standing_up`, `bending`, `using_phone`,
`calling_phone`, `interaction_or_gesture` (handshake, hug, pointing, waving:
what a fight detector confuses) and `other_normal` are the normal ones. A clip's
danger score is its worst window.

## Data used here

| Source | Licence | Use | Clips |
|---|---|---|---|
| SPHAR `utint_` (UT-Interaction) | MIT per SPHAR table | train/val/test: punch, kick, push vs handshake, hug, point | 120 |
| SPHAR `virat_` (VIRAT Ground) | research and commercial | train/val/test: walking, running, car/vehicle, gesturing (≤40 per class per scene) | 676 |
| SPHAR `meva_` | CC BY 4.0 | train/val/test: sit down | 22 |
| GMDCSA-24 | MIT | train/val/test: falls (timed) and daily activity, split by subject | 158 |
| SPHAR `bitint_` (BIT-Interaction) | non-commercial | **benchmark only** | 400 (23 corrupt upstream) |
| SPHAR `casia_` (CASIA action) | research | **benchmark only** | 410 (15 unreadable) |

Every other SPHAR prefix (UCF-Crime, Okutama, UCF-ARG, CAVIAR, Live Videos, ...)
is ignored by `ingest_sphar.py`. Benchmark clips are never trained on; they only
measure a model trained on the rest. `datasets/external/` and the media under
`behavior-dataset/` stay out of Git.

## Reproduce

```bash
git clone --filter=blob:none --no-checkout --depth 1 https://github.com/AlexanderMelde/SPHAR-Dataset datasets/external/sphar
git -C datasets/external/sphar sparse-checkout set --no-cone '/videos/*/utint_*' '/videos/*/virat_*' '/videos/*/meva_*' '/videos/*/bitint_*' '/videos/*/casia_*' /README.md /LICENSE
git -C datasets/external/sphar checkout master
```

```bash
git clone --depth 1 https://github.com/ekramalam/GMDCSA24-A-Dataset-for-Human-Fall-Detection-in-Videos datasets/external/gmdcsa24
```

```bash
python -m training.ingest_sphar --sphar datasets/external/sphar --out behavior-dataset
```

```bash
python -m training.ingest_gmdcsa24 --gmdcsa datasets/external/gmdcsa24 --out behavior-dataset
```

```bash
python -m training.extract_clip_poses --manifest behavior-dataset/manifests/sphar.jsonl --manifest behavior-dataset/manifests/gmdcsa24.jsonl --workers 4
```

```bash
python -m training.train_pose_action --manifest behavior-dataset/manifests/sphar.jsonl --manifest behavior-dataset/manifests/gmdcsa24.jsonl --poses datasets/prepared/pose-actions/poses --out reports/pose-action-candidate
```

Needs `mediapipe`, `opencv-python`, `numpy` and `scikit-learn` (Linux also needs
`libegl1` for MediaPipe). On 4 CPU cores extraction took about 25 minutes.

### Adding the local MEVA and CAUCAFall clips

The owner's checkout already has `behavior-dataset/manifests/meva.jsonl` (3,993
clips: sit down, stand up, pick up, texting, phone call, embrace) and
`caucafall.jsonl` (100 clips, falls on an IR CCTV camera). They use the same
manifest format, so on that machine add them to both commands:

```bash
python -m training.extract_clip_poses --manifest behavior-dataset/manifests/meva.jsonl --manifest behavior-dataset/manifests/caucafall.jsonl --workers 4
```

```bash
python -m training.train_pose_action --manifest behavior-dataset/manifests/sphar.jsonl --manifest behavior-dataset/manifests/gmdcsa24.jsonl --manifest behavior-dataset/manifests/meva.jsonl --manifest behavior-dataset/manifests/caucafall.jsonl --poses datasets/prepared/pose-actions/poses --out reports/pose-action-candidate-meva
```

That run fills `standing_up`, `bending`, `using_phone` and `calling_phone`, adds
CAUCAFall's falls (windows from `first_fall_frame` are `falling`, earlier ones
are not trained on as a fall) and MEVA embraces as fight look-alikes. It was not
run in this session: those clips exist only on the owner's machine.

## What must happen before anything ships

1. Labelled clips from the deployment camera (`datasets/golden-cctv/`), scored
   with the threshold fixed beforehand.
2. A browser port of `pose_action_features.py` checked against the Python
   features on the same skeletons, and the model exported (logistic regression
   is a matrix; gradient boosting needs ONNX).
3. A shadow period with the false-alarm rate measured on normal office hours.
4. Only then a `BehaviorKind`, with confirmation over several windows.
