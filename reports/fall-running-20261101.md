# Conservative fall/running trial — 2026-11-01

Owner requested fewer confusions and specifically prioritized falling and
running. This replaces the visible fight/fall trial with falling/running/normal
training and evidence confirmation. Screen-only; no alert, Telegram, storage,
new BehaviorKind or production credential changes. Fighting is inactive.

## Data and split

Existing permitted SPHAR, GMDCSA-24 and 100 CAUCAFall clips, plus **Running
Posture Analysis v1**, Ian Chester Tabumpama, CC BY 4.0,
<https://data.mendeley.com/datasets/9cr3fjhrzy/1>.
All 93 MOV files (1,269,809,792 bytes) match publisher SHA-256. Stable RunnerN
filenames: 33 clips, 15 participant groups; 20 train / 6 validation / 7 test
clips, 9/3/3 groups. Repeated takes stay together. The remaining 60 named/IMG
clips are benchmark-only: identity across naming families is unknown and may
overlap training. No unseen-participant claim is made for those 60.

MediaPipe Full skeletons at 3 Hz, browser cadence draw 0 for evaluation;
two seeded draws plus mirrors for training. Only training is augmented in this
run. Recording/participant group leakage check passed. 411 train, 120 validation,
104 test and 336 benchmark clips have classifier windows. 970 manifest clips
have no such window, 38 lack a pose file; excluded clips are not correct negatives.
Non-target window labels collapse to other_normal while original clip classes
are retained for negative breakdowns. Trained classes are falling/running/normal.

## Selection and runtime calibration

The trainer compares standardized logistic regression and HGB on mean validation
clip AUROC: logreg 0.9371, HGB 0.9119. An additional HGB-only fit checks the
actual low-false-positive runtime objective. With the same motion checks and
zero validation false clips, logreg catches 17/31 falls vs HGB 15/31; both catch
6/7 running clips. Therefore logreg remains selected. HGB results are retained
under `fall-running-20261101/hgb/` and never determine thresholds from test.

Initial trainer raw-window thresholds were fall 0.99 and running 0.999 under
a 2% validation false-positive cap. These are **not the final runtime thresholds**.
The exact TypeScript runtime is calibrated on validation only over the frozen
grid [0.8, 0.85, 0.9, 0.95, 0.975, 0.99, 0.995, 0.999]. Choose most true clips
with zero validation false clips, ties highest threshold: **fall 0.975, running
0.995**. This empirical zero does not guarantee zero on future footage.

Own-track evidence (a neighbour cannot confirm the current person's class):

- Fall: hip centre drops at least 0.35 torso units over the window, plus torso
  tilted at least about 30 degrees or hip close to visible ankles in image Y.
  Confirm at least two scored runs spanning 300 ms. Already lying, upright
  sitting and bending with stationary hips are rejected by synthetic regressions.
- Running: visible knees/ankles, at least four samples over a second, average
  hip-relative leg speed at least 0.75 torso units/s, upright torso and at least
  two ankle-order alternations in X or Y. Confirm at least two scored runs
  spanning 800 ms. A single leg impulse cannot confirm cyclic gait.
- Missing pose, invalid features, gaps over 1.2 s and tracker reset interrupt
  confirmation. Existing 2 s score expiry, Stop/reset and trial opt-out remain.

The initial 800 ms fall confirmation with a 45-degree tilt and 0.5-unit drop
caught just 7/31 validation falls; shortening confirmation caught 11/31. The
final 30-degree/0.35-unit geometry caught 14/31 at the raw threshold; runtime
threshold calibration brings this to 17/31 with zero validation false clips.
These policy revisions used validation; fixed test is regression evidence,
already reused by earlier work, not a new untouched holdout.

## Exact runtime replay results

The shipped TypeScript engine receives every sampled pose run and both track
slots, including missing poses, instead of using only stride-selected training
windows. Historical baseline is source and weights from `4ad351773b88`.

| Fixed test, scorable clips | Previous live engine | This engine |
| --- | ---: | ---: |
| Falls caught | 14/23 | **8/23** |
| False fall clips | 5/81 | **0/81** |
| Running caught | unavailable | **5/7** |
| False running clips | unavailable | **0/97** |

**83 additional test clips are unscorable.** This version deliberately trades
recall for fewer confusions: 15/23 scorable test falls are missed. It is not a
general improvement in accuracy and is not qualified for automatic safety alerts.
In validation the runtime can score two extra clips (122 total) because it sees
startup windows; trainer scores use a 0.5 s stride. Neither result is substituted
for the other. Raw-model metrics use the trainer's original thresholds and
remain in `pose-action-evaluation.json`; runtime metrics in `runtime-replay.json`
apply to shipped thresholds and confirmation.

Running Posture benchmark-only: 56/60 running clips caught; no negative clips
in that source, so no source-specific specificity estimate. Outside-source BIT:
no fall/running false flags in 273 scorable clips, 104 unscorable. CASIA remains
poorly covered (5 scorable, 390 unscorable). Public treadmill/staged footage is
not deployment-camera footage. Stable dataset slots do not simulate production
tracking failures, which can further reduce recall. Low frame rate, occluded
legs, frontal gait and camera movement remain limits. No out-of-fold estimate
was run for this release (`NOT_RUN`, not zero error).

## Artifacts and reproduction

Final `public/models/action-shadow/model.json`: 23,713 bytes,
SHA-256 `3ae2d9aa8e83fe1790a99495117668893821922588b07769855c5a9e99cf7f97`.
Exported probabilities match scikit-learn exactly on the checked windows;
TypeScript feature/model parity is pinned by the committed fixture. Raw videos,
skeletons and pickle checkpoints are ignored and not shipped.

```text
python -m training.ingest_running_posture
python -m training.extract_clip_poses --help
python -m training.train_pose_action \
  --manifest behavior-dataset/manifests/sphar.jsonl \
  --manifest behavior-dataset/manifests/gmdcsa24.jsonl \
  --manifest behavior-dataset/manifests/caucafall.jsonl \
  --manifest behavior-dataset/manifests/running-posture.jsonl \
  --poses datasets/prepared/pose-actions/poses-3hz \
  --out reports/fall-running-20261101 \
  --checkpoint training/checkpoints/fall_running_20261101.pkl \
  --cadence browser --draws 2 --targets falling,running \
  --max-false-positive-rate 0.02 --skip-oof --collapse-normal \
  --export reports/fall-running-20261101/candidate-model.json \
  --fixture work/fall-running-fixture.json
python -m training.prepare_action_replay \
  --manifest behavior-dataset/manifests/sphar.jsonl \
  --manifest behavior-dataset/manifests/gmdcsa24.jsonl \
  --manifest behavior-dataset/manifests/caucafall.jsonl \
  --manifest behavior-dataset/manifests/running-posture.jsonl \
  --poses datasets/prepared/pose-actions/poses-3hz --out work/pose-replay.jsonl
node --experimental-strip-types scripts/evaluate-action-runtime.mjs \
  --input work/pose-replay.jsonl --model reports/fall-running-20261101/candidate-model.json \
  --out reports/fall-running-20261101/runtime-calibration.json --calibrate
```

Apply only validation-chosen thresholds to the exported model, then replay with
`--model public/models/action-shadow/model.json` without `--calibrate`.
For historical comparison, export old `action-{shadow,model,features}.ts` together
from `4ad3517` into an ignored local directory, and supply `--baseline-module`
and `--baseline-model`. Replay report pins hashes of model, input and current
runtime sources. HGB comparison repeats the train command with `--models hgb`
and separate output/checkpoint/fixture paths, then validation calibration only.
Set OMP/OPENBLAS/MKL threads to 4 to bound CPU usage locally.

Local checks and selected-video browser demonstrations are recorded in
`fall-running-20261101/verification.json`; these demonstrations are plumbing
checks, not unbiased accuracy measurements. No physical camera has been measured.
