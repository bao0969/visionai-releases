# Pose action candidate: danger and normal actions (2026-10-28)

> Superseded the same day: features became per-second over 3 s windows and the
> model was retrained at the browser's pose cadence for the dashboard shadow; see
> `reports/pose-action-shadow-20261028.md`. Numbers below describe commit a79cf99.

**Decision: CANDIDATE, NOT PROMOTED.** Nothing is wired into the dashboard, no
`BehaviorKind` is added, punching/fighting/slapping/holding_weapon stay
fail-closed. Runbook: `docs/pose-action-training.md`. Raw numbers:
`reports/pose-action-candidate-20261028/pose-action-evaluation.json`, per-clip
scores in `clip-scores.jsonl` next to it.

**Independent metric correction (Codex, 2026-10-28):** window macro F1 now
includes classes present in either truth or predictions, including zero-F1
missed/spurious classes. Recounting the saved confusion matrices changes HGB
validation macro F1 from 0.6613 to **0.4724** and test macro F1 from 0.64 to
**0.5486**. The original JSON and clip scores are retained unchanged;
`metric-audit.json` records their hashes and the independent calculation.
Clip recall/false alarms, AUROC, chosen model and thresholds are unchanged;
selection prioritizes validation danger AUROC, where HGB already wins.
No real-data inference or retraining was performed for this correction.

## What was trained

MediaPipe Pose Full skeletons (the model the dashboard already runs, hash
checked) at 10 Hz, up to two people per clip, cut into 2 s windows. 230 features
per window: body shape and limb speeds in torso units for the more active person
and the other one, torso tilt and hip drop, and for two people their distance,
how fast it closes and how near one's hands/feet come to the other's body.
Training windows are also mirrored left-right. Validation chose gradient
boosting (`HistGradientBoostingClassifier`) over logistic regression:

| on validation | fighting AUROC | falling AUROC | window macro F1 |
|---|---:|---:|---:|
| logistic regression | 0.986 | 0.970 | 0.42 |
| gradient boosting (chosen) | 0.999 | 0.989 | 0.47 |

Classes: `fighting` (punch, kick, push) and `falling` are the danger classes;
`walking`, `running`, `sitting_down`, `interaction_or_gesture` (handshake, hug,
point, waving) and `other_normal` (car/vehicle, daily indoor activity) are the
normal ones trained here. `standing_up`, `bending`, `using_phone`,
`calling_phone` have no data in this run (they come with the owner's MEVA
manifest). A clip's danger score is its highest window probability; thresholds
were picked on validation (fighting 0.40, falling 0.95) and then frozen.

## Data

Licence-gated as in `training/real_cctv_sources.json`. Trainable: UT-Interaction,
VIRAT and MEVA clips from SPHAR, and GMDCSA-24. Benchmark only, never trained:
BIT-Interaction (non-commercial) and CASIA (research).

| split | groups | fighting | falling | walking | interaction / gesture | other normal | sit down | running |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| train | 14 UT sequences, 7 VIRAT scenes, GMDCSA subjects 1-2, 2 MEVA dates | 42 | 41 | 109 | 75 | 111 | 9 | 3 |
| val | 3 UT, 2 VIRAT, subject 3, 1 MEVA date | 9 | 21 | 27 | 9 | 34 | 1 | 1 |
| test | 3 UT, 2 VIRAT, subject 4, 1 MEVA date | 9 | 15 | 18 | 18 | 47 | 1 | 0 |

Group leakage check PASSED. 976 trainable clips were registered; 376 produced
no scorable window (fewer than 10 of 20 samples with a skeleton), almost all
VIRAT: its people are 40-130 px tall and MediaPipe finds no pose. Running a COCO
person detector first and posing each crop (the dashboard's route) was tried on
the worst clips and found *fewer* poses (4 vs 14 of 106 samples) at ten times
the cost, so it was dropped. 38 benchmark clips are corrupt in the SPHAR
repository itself ("moov atom not found").

## Results

### Within the training datasets (unseen recording groups)

Pooled out-of-fold (5 folds by recording group, 600 clips) and the fixed test
split, at the validation thresholds:

| | fighting OOF | fighting test | falling OOF | falling test |
|---|---:|---:|---:|---:|
| AUROC | 0.998 | 1.000 | 0.988 | 0.969 |
| recall | 60/60 | 9/9 | 68/77 (88%) | 9/15 (60%) |
| false alarms on other clips | 11/540 (2.0%) | 0/99 | 17/523 (3.3%) | 2/93 (2.2%) |

Fight false alarms OOF: handshake 3/20, hug 2/20, point 0/20, VIRAT gesturing
2/42, walking 3/154. Fall false alarms all fall on GMDCSA daily activity:
lying down to sleep (5), exercising (4), sitting down.

Test windows (709): accuracy 0.77, corrected macro F1 0.5486; fighting window recall 0.91
precision 1.00; falling 0.54 / 0.68; walking 0.79 / 0.60; sit-down 0/1 windows
in the saved confusion matrix.

### On a dataset it never saw: BIT-Interaction (benchmark only)

| | fight clips flagged | look-alikes flagged |
|---|---:|---:|
| box (punch) | 16/45 | handshake 4/48 |
| kick | 18/41 | high five 1/46 |
| push | 14/42 | hug 5/49 |
| | | pat 1/40 |
| | | **bend 23/42** |

Fight AUROC 0.68; at the frozen threshold recall 37.5% (48/128), precision 58.5%,
false alarms 15.1% (34/225). **This is the number that matters**: 60 training
fights from one dataset (UT-Interaction, 2 sets) learn UT's way of fighting,
not fighting. Bending over, which no training clip shows, reads as an attack
more often than real punches do. CASIA gave 4 scorable clips (people too small)
and says nothing.

## What this means

- The pipeline works end to end and is reproducible from public data on a CPU.
- Inside the training datasets the separation is near perfect, which mainly says
  those datasets are easy (staged, one scene style each).
- Across datasets the fight detector is weak and the fall detector is untested
  outside GMDCSA-24. Neither is close to an alert.

## Next steps, in order of value

1. Run the same trainer with the owner's local MEVA (3,993 clips: pick-up/bending,
   sit/stand, phone, embrace) and CAUCAFall (IR CCTV falls) manifests; the commands
   are in `docs/pose-action-training.md`. MEVA's 1,336 pick-ups are exactly the
   bending look-alike that fails on BIT, and CAUCAFall gives falls from a real
   CCTV camera.
2. More commercially usable fight footage: Surveillance Camera Fight needs the
   owner's licence decision; deployment-camera staged clips are best.
3. Labelled clips from the deployment camera (`datasets/golden-cctv/`).
4. Only after a cross-dataset result holds: a browser port of the features, a
   shadow period, then a `BehaviorKind`.

## Reproducibility

Code: `training/ingest_sphar.py`, `training/ingest_gmdcsa24.py`,
`training/extract_clip_poses.py`, `training/pose_action_features.py`,
`training/train_pose_action.py`; tests `tests/test_pose_action.py`. SPHAR
master `6f2be47ef810865c1a15595d976e15169a0df4a1`; GMDCSA-24 default branch,
2026-10-28. Pose model SHA-256 `4eaa5eb7…c4ad`; local checkpoint SHA-256
`e1eac5d64c1f2562858a6f4ad9e981a8275c244a6f236d75d6bffb82f561112f`. Checkpoint stays local
(`training/checkpoints/`, gitignored).
Single run, seed 20261028, 4 CPU cores: extraction ≈25 min, training 7 min.
