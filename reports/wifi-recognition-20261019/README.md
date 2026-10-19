# Wi-Fi recognition work, 2026-10-19

The owner wants occupancy including stationary people, and walking detection.
The office is always occupied. No quiet interval is relabelled as empty.

## Result

- Full-rate ten-minute shared-office trials preserve the existing background,
  refuse armed boards, and record background/walking/still labels with CSI.
- Optional genuine-empty server calibration has a leave delay, protects its
  shape against occupied refinements, and is not required for the office trial.
- A stationary trial cannot pass on the two-minute occupancy hold. Reports use
  mapped sensor time, and show input holes, invalid periods and missing classes.
- The gain-normalization candidate was rejected: its static recall gain on one
  corpus came with extra empty-room false presence. No new Wi-Fi model ships.
- Real Claude Code was called, but hit its session limit before completing an
  audit. Review remains pending its 13:10 Asia/Bangkok reset; no Claude approval
  is claimed.

## Verification

- 1,165 web tests pass, including server calibration, occupied-office trials,
  retained references, delayed sensor timestamps and ground-truth exclusion.
- Typecheck, full ESLint, staged secret guard and model integrity pass.
- Next production build passes with Wi-Fi enabled. The earlier disabled-feature
  production build also passed the existing isolated nine-check HTTP smoke.
- Browser verification on a separate loopback-only production server: login,
  paired fixture board, server calibration (reference persisted at 11:01:26 ICT),
  start/label/stop/download trial, CLI rescore and no browser console errors.
  These packets were deliberately synthetic UI fixtures, never accuracy evidence.
- The short fixture recording had 141 CSI reports, full input coverage and zero
  eligible stationary samples. Both UI and independent CLI correctly reported
  insufficient evidence instead of a stationary success percentage.
- Latest main CI before this work: VisionAI CI and verify succeeded on 8e4972b.
  New-commit CI/deployment are to be checked after push.

## Remaining evidence

No newly labelled physical-site recording exists yet. An occupied-office
trial can compare local walking to office background; it cannot establish an
empty-room false rate or isolate one motionless person from everybody else on
the same radio link. See `docs/wifi-recognition-validation.md` for the procedure,
limits, rejected candidate and Claude handoff. A correct pipeline is not itself
a qualified human detector.
