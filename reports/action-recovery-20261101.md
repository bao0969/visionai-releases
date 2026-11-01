# Repair missing fall/running output — 2026-11-01

Owner reports no recognizable output while running in place with legs visible.
No camera footage or numeric diagnostics from that session were available;
we cannot establish that session's specific cause or claim it is now accurate.
This revision repairs reproducible input, cadence and display defects and
removes a running check incompatible with sparse front-facing gait sampling.
Model weights/training data are unchanged; no new training-accuracy claim.

## Reproduced defects and changes

- `selectPoseTargets` rejected boxes whose long side exceeded the frame's short
  side. A full-body 600 px person in a 360x640 frame, or a wide lying person in
  640x480, could never reach pose inference. The crop now keeps the complete
  rectangular ROI when an in-frame square would cut it; the worker pads it to
  square and maps landmarks back through padding. Input is capped at 768 px
  without stretching. Ordinary existing square crops use the same coordinates.
- A 400 ms pose run received an 800 ms rest. Capture intervals exceeded 1.2 s:
  four samples cannot fit the 3 s action window. With action sampling requested,
  rest is half the measured latency (400 + 200 ms plus scheduling). Posture-only
  rest remains twice latency. Watchdog, generation, stale-result checks and
  bounded CPU rest remain. Very slow machines can still miss enough samples;
  the panel reports a slow measured pose cadence.
- Confirmed actions previously appeared only in the separate trial panel.
  Matching, fresh, confirmed track results now label the live video box
  `Nghi chạy · thử` / `Nghi té ngã · thử`. A display copy is used only at
  `drawDetections`; frame evidence, history, training samples and alert decisions
  retain their original posture detections. No action labels become alerts.
- Running no longer requires two ankle-order sign changes in sampled image X/Y.
  At 3 Hz, especially from the front, a real gait can lack those crossings.
  It still needs four visible knee/ankle samples spanning >=1 s, upright torso,
  >=3 moving intervals (>=0.3 torso units/s) and mean leg speed >=0.5 units/s,
  trained class score and >=800 ms confirmation. A single impulse, static
  waving/standing and invisible legs are not sufficient.
- Fall needs >=0.35-unit hip drop, tilt >=~30 degrees or hip near visible ankles,
  and a downward interval >=1 torso unit/s over <=1.2 s. Evidence is remembered
  for <=1.2 s so classifier peak can follow motion; confirmation still >=300 ms
  and two runs. Slowly lying down and already-lying poses do not qualify. Track
  reset clears remembered evidence. No speculative ID transfer is introduced.
- Panel shows pose/scoring counts, distinguishes absent skeleton from short
  history, and explains motion/score rejection even below threshold. Per-class
  explanation belongs to the same person as the maximum score displayed.

## Operating point and limits

Numeric thresholds use validation only, maximum recall under <=2% false-clip
rate; ties fewer false clips, then lower threshold (floor 0.8) to avoid choosing
an unnecessarily restrictive score inside an otherwise identical operating
region. Grid is in `runtime-calibration.json`. Final: fall **0.85**, running
**0.8**. Validation: fall 16/31, false 1/91; running 6/7, false 0/115.
HGB comparison under the same checks catches only 14/31 validation falls at
zero false clips (6/7 running), so logistic weights remain selected.

Runtime explorations also tried a lower hip drop plus torso-collapse cue and a
2 s motion memory. They caught 18/31 validation falls with no false clips, but
reused fixed-test regression exposed extra exercise/sleeping confusions. Those
policies were rejected; original geometry is kept with a fast-drop requirement
and shorter memory. Thus the **runtime policy has seen reused test regressions**;
it is not a blind research holdout. Only numeric threshold calibration is
validation-only. Intermediate calibration receipts are preserved separately.

| Scorable fixed-test pose streams | Prior `3d028b0` | This revision |
| --- | ---: | ---: |
| Falls caught | 8/23 | 9/23 |
| False fall clips | 0/81 | 2/81 |
| Running caught | 5/7 | 6/7 |
| False running clips | 0/97 | 0/97 |

83 additional test clips are unscorable, never counted as true negatives.
Running Posture benchmark: 59/60 caught; identity overlap with training remains
unknown. This is mainly treadmill footage, not an owner-camera or general
front-facing-running benchmark. The synthetic front-facing test verifies the
removed crossing condition, not real front-facing accuracy. **14/23 test falls
are missed**, and normal lying/sleeping can still look like a fall. The input
and scheduler fixes are not represented by offline stable-slot pose replay.
Their evidence is regression tests and actual browser video/worker runs.
No automatic alerts, Telegram, server credentials or production auth changes.

## Verification and reproduction

Same data/fixture and training provenance as `reports/fall-running-20261101.md`.
Model now 23,710 bytes; only thresholds changed. SHA-256:
`aa4d9f1e55736d820fa90dc15ea891fa84cd0c2c8d55b95bc53e877f360b64d4`.
Scikit-learn/TypeScript probability parity remains checked by the committed
fixture. Current runtime scripts pin model/input/source hashes in reports.

```text
node --experimental-strip-types scripts/evaluate-action-runtime.mjs \
  --input work/pose-replay.jsonl --model public/models/action-shadow/model.json \
  --out reports/action-recovery-20261101/runtime-calibration.json \
  --calibrate --max-fpr 0.02 --tie lowest
```

Replay without `--calibrate`, with `--baseline-model` from `3d028b0` and
`--baseline-module` pointing to that revision's action-shadow.ts alongside its
action-model/features/motion dependencies. `runtime-replay.json` contains clip
outcomes and unscorable counts. Browser selected-video demonstrations are
plumbing/visual checks, not an accuracy estimate. Receipt:
`action-recovery-20261101/verification.json`.
