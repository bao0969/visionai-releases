# Action shadow: browser port and cadence retrain (2026-10-28)

**Decision: SHADOW ONLY, OFF BY DEFAULT.** Step 3 of
`reports/pose-action-candidate-20261028.md`: the fight/fall candidate now runs in
the dashboard behind `NEXT_PUBLIC_VISIONAI_ACTION_SHADOW=on`, counts what it would
have flagged and shows it in "Chẩn đoán kỹ thuật". It sends no alert, writes
nothing, has no `BehaviorKind`; `app/runtime-features.test.ts` checks that the
decision and behaviour engines cannot see it. Operator guide:
`docs/action-shadow.md`. Raw numbers: `reports/pose-action-shadow-20261028/`.

## Why the model was retrained

The dashboard's pose worker measures each person about once a second (up to
three times a second with the shadow on, slower when a run exceeds 300 ms). The
first candidate was trained on 10 Hz skeletons in 20-sample windows, so in the
browser it would have seen 2-6 samples where it learned from 20 and speeds
measured per sample, not per second. Porting it unchanged would have measured
nothing. So:

- **Features are now per second of real time** and windows are the last 3 s of
  samples, whatever their spacing (`training/pose_action_features.py`, ported
  line for line to `lib/ai/action-features.ts`).
- **Training thins each 10 Hz skeleton track to the browser's cadence**: gaps
  drawn uniformly from 0.33-0.6 s (`browser_cadence`), three random draws plus
  their mirror images per training clip, one fixed draw per scored clip.

Same data, splits and protocol as the first candidate (SPHAR UT-Interaction/
VIRAT/MEVA and GMDCSA-24 train; BIT-Interaction benchmark only).

## 10 Hz vs browser cadence

Gradient boosting chosen on validation in both runs. Thresholds chosen on
validation: native fighting 0.10 / falling 0.90; browser 0.95 / 0.85.

| | 10 Hz (reference) | browser cadence (shipped as shadow) |
|---|---:|---:|
| fighting AUROC, out-of-fold (60 fights) | 0.990 | 0.994 |
| fights caught OOF / false alarms OOF | 55/60 · 14/501 | 48/60 · 3/459 |
| fighting test (9 fights) | 8/9, 0 false | 7/9, 0 false |
| falling AUROC, out-of-fold (77 falls) | 0.986 | 0.970 |
| falls caught OOF / false alarms OOF | 65/77 · 16/484 | 60/77 · 16/442 |
| falling test (15 falls) | 9/15, 1 false | 9/15, 2 false |
| **BIT-Interaction fight AUROC (never trained on)** | **0.686** | **0.686** |
| BIT fights caught / look-alikes flagged | 39/130 · 24/224 | 15/107 · 10/196 |
| BIT bending flagged as fight | 18/42 | 9/32 |

Window-level macro F1 (corrected formula of commit 8b8f9fd, recomputed from the
stored confusion matrices): browser validation 0.451 (logistic regression 0.434),
test 0.648; 10 Hz validation 0.449, test 0.614. It does not change the choice of
model, which is made on danger AUROC first.

Fewer samples cost little inside the training data. The high browser threshold
(0.95, picked on 9 validation fights) trades recall for fewer false alarms. The
cross-dataset weakness is unchanged: a fight that does not look like
UT-Interaction is usually missed, and bending over is still the main false fight.
Fall false alarms are GMDCSA daily activity (lying down to sleep, exercising).
The browser run scores fewer clips (923 have no scorable window, against 830 at
10 Hz): at 2-3 Hz small people more often have under four usable samples in 3 s.

## Browser port checks

- `tests/fixtures/action-shadow-parity.json`: ten held-out test windows (fight,
  fall, walking, interaction, daily activity) at browser cadence with their raw
  skeletons. TypeScript features equal Python's to 1e-9 relative; the exported
  model's probabilities equal scikit-learn's to 1e-6
  (`lib/ai/action-features.test.ts`). The export itself is checked against
  scikit-learn on every test window before it is written (max difference 0.0).
- `public/models/action-shadow/model.json`: 1,497,600 bytes, SHA-256
  `4521e54d33e541058dbdfb06be6c2565d8c0b823aed69e65da0cc8028dba80f2`, declared in
  `app/pose-assets.ts`, verified by `pnpm run models:verify` and by the page before
  use. Fetched only with the flag on. Local checkpoint SHA-256
  `bab3a38c07963c549fc71c2f2e06bb05a54636241bf63850163eed2dd8527711`.
- Chromium (headless, CPU only) with the flag on and a fake camera playing the
  held-out UT-Interaction punches/pushes/kicks: logged in, model verified and
  loaded, windows scored, the diagnostics row rendered, no page errors, "Nguy hiểm"
  still "Không khả dụng". It scored only 2 windows in 2 minutes because that
  machine ran the whole loop at about one frame a second (pose cadence 0.89 s)
  and found skeletons in few runs. **That proves the plumbing, not detection.**
- Web 1,306 tests, TypeScript, ESLint, `next build`, `vinext build`, HTTP E2E,
  model gate; Python suite and ruff.

## What is not known

How often it fires on the office camera during normal hours, and whether it
fires on anything real. That is what the shadow is for: run it on the
deployment PC for several working days, note every event against what happened,
and only then decide (criteria in `docs/action-shadow.md`). The pose cadence it
actually gets there is printed on the same line; the model was trained for gaps
of 0.33-0.6 s.
