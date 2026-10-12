# MMAction2 / PySKL / ByteTrack integration — 2026-10-12

## Result

Implemented a local executable path for action-candidate evaluation. It uses
MMAction2's STGCN++ implementation of the PySKL algorithm, Roboflow ByteTrack,
the already shipped COCO person detector and MediaPipe Full. There is no new
production behavior mapping or automatic alert. No model training was started.

Upstream source is MMAction2 v1.2.0 commit
`4d6c93474730cad2f25e51109adcf96824efc7a3`, installed editable in an isolated
Python 3.11 environment. The ordinary PyPI wheel omitted the DRN namespace;
editable official source fixes standard imports without a stub or patched ops.
The checkpoint comes from the official model zoo, 5,859,545 bytes, SHA-256
`86e1e77a7b27dd53c6ccc1600a4cc3c321ec8e04d17f25a41fbbb7896026945a`.
The code builds the model without invoking the old checkpoint loader and uses
`torch.load(weights_only=True)` plus strict `state_dict` loading.

## Actual video integration smoke

Source: upstream `demo/demo_skeleton.mp4`, an NTU-style laboratory hugging clip.
This is not an independent camera benchmark and may share the training domain.

| Observation | Result |
|---|---|
| Decoded source frames used | First 66 continuous frames of 72 |
| Source cadence | 30 Hz, actual decoder presentation timestamps |
| Timestamp span | 2.167 s |
| Tracked participants retained | 2 |
| Pose frame coverage | 64/66 and 65/66 |
| Ambiguous pose assignments rejected | 1 |
| Pose extraction wall time | 16.396 s |
| One-clip STGCN++ inference | 211.866 ms |
| Highest class | `hugging other person`, score 0.986381 |
| Next classes | punching/slapping, pat on back (scores below 0.004) |
| Camera accuracy / alert eligibility | unverified / disabled |

The video header reports 28.0519 FPS, but actual presentation timestamps run at
30 Hz with a 200 ms discontinuity near the end. Applying those timestamps to all
72 frames is rejected by the irregular-cadence gate. The final native extraction
and inference used a continuous prefix, explicitly for compatibility testing.
Earlier nominal-FPS smoke timings are superseded by the measurements above.

An earlier square crop included both people, repeatedly selecting a neighbour.
The corrected extractor keeps the target rectangle and pads it to a square,
projects away padding, rejects ambiguous ownership, and includes every observed
participant in quality checks. This prevents accepting a two-person interaction
after quietly losing one participant. These ownership/ByteTrack rules still need
identity-switch ground truth on occluded camera scenes; this demo is not such a
benchmark.

## Validation and review

- Full Python suite: 179 tests and 33 subtests passed; Ruff passed.
- Full web suite: 1,020 tests passed with serial execution. The unchanged timing
  ratio test initially failed while native/video and other validation processes
  competed for CPU; it passed in isolation. No threshold was loosened.
- TypeScript typecheck, full ESLint, shipped-model integrity, secret gate,
  Next production build and isolated HTTP smoke (9 checks) passed locally.
- Claude Code ran a runtime probe and reviewed the integration. Its finding that
  undeclared track IDs could expand `expected_track_ids` was fixed: the declared
  IDs now form a closed set, with a regression test. Model loading hashes the
  exact bounded byte buffer passed to `torch.load(weights_only=True)`.
- This smoke does not measure false alerts, recall, calibration, tracker identity
  switches or accuracy on Imou. Research output cannot enable production alerts.

## Scope and next measurement

The profile is a 60-class laboratory-action classifier. It retains the exact
NTU class meanings, including combined punching/slapping, and provides no knife
detector. The existing browser posture worker samples about once per second;
that is below the candidate's dense-action gate. Whole-pipeline extraction here
is substantially slower than realtime on this CPU. Model-only latency cannot be
quoted as complete live latency.

Run the documented pipeline on separately reviewed Imou clips and normal scenes
before activation. Compare event misses, false alerts/hour, alert delay and
identity switches. Check data rights for target footage and model use as usual;
the included upstream code license does not turn dataset terms into a blanket
permission. See `docs/action-recognition-candidates.md` for reproducible commands.
