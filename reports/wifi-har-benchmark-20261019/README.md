# Wi-Fi HAR: compact primary benchmark

**Reviewer acceptance pending. Public-data only; no site validation.**

Public datasets use S3/C3/C5/C6/ESP32 receivers in other rooms, not the owner's ESP32-C6 site. BUET is unlicensed; ESPectre is GPL-3.0. Evaluation only: **no weights or derived models may ship**.

**CONFOUNDED: BUET empties were in one 15-minute block, sit/stand 16-93 minutes later, and nine of twelve walks approximately 4.7 days earlier (phase 2); ESPectre empties mostly differ in date from same-date static/motion pairs. Capture chronology is reviewer-provided pc_monotonic_ns evidence; this code does not independently remeasure the raw CSV chronology. Neither corpus establishes stationary-person detection. Negative controls test learnable drift; failure of a small control model cannot remove the known design confound.**

C beside a presence score, delta or session count means CONFOUNDED. Mean ± sample SD is across seeds after pooling disjoint folds inside each seed. One-seed SD is unavailable, not zero. Confusion matrices sum seeds and folds; repeated windows across seeds are not independent samples.

Status: **COMPLETED; REVIEW PENDING**. Git HEAD: `92775578160817099ac15c9fa882bf2856d50d66`. Training fits: 286; wall seconds: 1064.594000000001. ONNX max absolute logit difference: 2.086162567138672e-07.

## Answers

- (a) No: 0/40 eligible primary learned model/representation/protocol rows beat the heuristic on BOTH lower empty window FP and higher static recall on identical heuristic-supported windows. All per-row rates and empty-session counts are in the tables. These are seed-mean comparisons, not significance tests or stationary-person evidence; all presence scores are CONFOUNDED.
- (b) B reaches ≥5 pp macro-F1 gain over A in 5/20 primary model/protocol pairs. 0/5 models do so in EVERY reported primary protocol (none); this is the definition of consistent used here. B−A ranges -0.1591 to +0.0950 C. This does not establish a hardware limit or validate a richer uplink at the owner's site.
- (c) A-ref: F1 improves in 11/20 pairs; lower empty FP AND higher static recall in 3/20; F1 delta range -0.2029 to +0.1350 C; B-ref: F1 improves in 10/20 pairs; lower empty FP AND higher static recall in 3/20; F1 delta range -0.2117 to +0.1057 C. Exact matched plain/reference arms use the same support, training budget and seeds. Reference conditioning remains capture-confounded; it cannot establish motionless-person detection.
- (d) A25−A macro-F1: mean -0.0061 C across 20 model/protocol pairs; range -0.1562 to +0.0726 C; 3/20 lose ≥5 pp; A50m−A macro-F1: mean -0.0255 C across 20 model/protocol pairs; range -0.2640 to +0.0762 C; 5/20 lose ≥5 pp. Negative deltas mean uplink loss cost. All paired arms use post-aligned source windows; 25-report/5 s inputs and masked 10 s inputs normalize delivered reports only. Calibration is held fixed. Confounded public-data gains alone do not justify permanent 4 s posting; a labelled site cadence trial is required.
- (e) buet_empty_time: 2/10 positive rows; highest-AUC example A/logistic F1=0.7594, AUC=0.8690; buet_stand_block: 2/10 positive rows; highest-AUC example B/logistic F1=0.7547, AUC=0.7554; espectre_empty_date: 0/10 positive rows; highest-AUC example A/logistic F1=0.4330, AUC=0.4405. Positive means seed-mean pooled AUC≥0.65 AND F1≥0.60. Empty-block/date positives demonstrate learnable recording nuisance with no occupancy change. Stand-block positives also conflate position with time; some ESPectre dates also change rooms. All BUET and ESPectre empty/static figures remain CONFOUNDED by the known capture design even when a negative-control model is not positive.

## Headline grouped results

Each arm shows all-window macro-F1 / heuristic-matched empty FP / heuristic-matched static recall. The simultaneous-improvement flag compares strictly lower empty FP AND strictly higher static recall on common supported windows.

| Split | Model | A: F1 / FP / static recall | B: F1 / FP / static recall | Beats heuristic both A/B |
|---|---|---|---|---|
| buet_loso | cnn | 0.4258 ± 0.0295 C / 1.0000 ± 0.0000 C / 0.7692 ± 0.1666 C | 0.4402 ± 0.0336 C / 0.7585 ± 0.2291 C / 0.6096 ± 0.1783 C | False/False |
| buet_loso | cnn_transformer | 0.4592 ± 0.0848 C / 0.7421 ± 0.1959 C / 0.4545 ± 0.1081 C | 0.4347 ± 0.0429 C / 0.7705 ± 0.3036 C / 0.5433 ± 0.2305 C | False/False |
| buet_loso | heuristic | 0.5659 C / 0.1639 C / 0.4161 C | 0.5659 C / 0.1639 C / 0.4161 C | None/None |
| buet_loso | logistic | 0.6189 C / 0.3279 C / 0.3914 C | 0.6771 C / 0.2361 C / 0.4441 C | False/False |
| buet_loso | tcn | 0.4493 ± 0.0567 C / 0.7694 ± 0.0906 C / 0.5258 ± 0.3122 C | 0.3512 ± 0.0844 C / 0.9344 ± 0.0583 C / 0.6206 ± 0.2541 C | False/False |
| buet_loso | transformer | 0.3297 ± 0.1179 C / 0.9060 ± 0.1179 C / 0.7533 ± 0.1545 C | 0.3633 ± 0.0526 C / 0.8393 ± 0.1961 C / 0.7045 ± 0.1187 C | False/False |
| buet_to_espectre | cnn | 0.3158 ± 0.1133 C / 0.7542 ± 0.3200 C / 0.4561 ± 0.4324 C | 0.1737 ± 0.0776 C / 0.6234 ± 0.5438 C / 0.1222 ± 0.1306 C | False/False |
| buet_to_espectre | cnn_transformer | 0.3151 ± 0.0490 C / 0.9536 ± 0.0723 C / 0.5632 ± 0.2135 C | 0.1660 ± 0.0957 C / 0.3766 ± 0.5438 C / 0.2560 ± 0.4434 C | False/False |
| buet_to_espectre | heuristic | 0.5029 C / 0.8924 C / 0.6709 C | 0.5029 C / 0.8924 C / 0.6709 C | None/None |
| buet_to_espectre | logistic | 0.2540 C / 0.9051 C / 0.0732 C | 0.3150 C / 0.0127 C / 0.0000 C | False/False |
| buet_to_espectre | tcn | 0.3348 ± 0.1348 C / 0.7416 ± 0.4178 C / 0.2969 ± 0.1901 C | 0.1757 ± 0.1389 C / 0.6667 ± 0.5774 C / 0.2670 ± 0.4342 C | False/False |
| buet_to_espectre | transformer | 0.2290 ± 0.0765 C / 0.7099 ± 0.5024 C / 0.2643 ± 0.3760 C | 0.2840 ± 0.0377 C / 1.0000 ± 0.0000 C / 0.5919 ± 0.4126 C | False/False |
| espectre_loeo | cnn | 0.2782 ± 0.0395 C / 0.8143 ± 0.0760 C / 0.3033 ± 0.0949 C | 0.2343 ± 0.0346 C / 0.4198 ± 0.3954 C / 0.1616 ± 0.0852 C | False/False |
| espectre_loeo | cnn_transformer | 0.3003 ± 0.0228 C / 0.8228 ± 0.2051 C / 0.2506 ± 0.1034 C | 0.2454 ± 0.0489 C / 0.4177 ± 0.4988 C / 0.2762 ± 0.1036 C | False/False |
| espectre_loeo | heuristic | 0.5029 C / 0.8924 C / 0.6709 C | 0.5029 C / 0.8924 C / 0.6709 C | None/None |
| espectre_loeo | logistic | 0.4649 C / 0.8513 C / 0.4583 C | 0.5332 C / 0.7595 C / 0.5285 C | False/False |
| espectre_loeo | tcn | 0.2586 ± 0.0457 C / 0.9114 ± 0.1535 C / 0.1843 ± 0.0799 C | 0.2267 ± 0.0681 C / 0.7532 ± 0.4275 C / 0.2964 ± 0.2044 C | False/False |
| espectre_loeo | transformer | 0.2688 ± 0.0488 C / 0.7352 ± 0.2674 C / 0.2696 ± 0.1392 C | 0.2153 ± 0.0565 C / 0.7532 ± 0.4275 C / 0.2447 ± 0.1908 C | False/False |
| espectre_to_buet | cnn | 0.2383 ± 0.1048 C / 1.0000 ± 0.0000 C / 0.3481 ± 0.5650 C | 0.2262 ± 0.0144 C / 0.8861 ± 0.1973 C / 0.8399 ± 0.2773 C | False/False |
| espectre_to_buet | cnn_transformer | 0.3104 ± 0.2025 C / 1.0000 ± 0.0000 C / 0.6612 ± 0.5727 C | 0.2110 ± 0.0119 C / 0.9986 ± 0.0024 C / 0.9507 ± 0.0855 C | False/False |
| espectre_to_buet | heuristic | 0.5922 C / 0.4979 C / 0.6628 C | 0.5922 C / 0.4979 C / 0.6628 C | None/None |
| espectre_to_buet | logistic | 0.4323 C / 1.0000 C / 0.5411 C | 0.4460 C / 1.0000 C / 0.5757 C | False/False |
| espectre_to_buet | tcn | 0.2014 ± 0.0888 C / 0.6667 ± 0.5774 C / 0.6634 ± 0.5745 C | 0.2390 ± 0.0519 C / 0.8397 ± 0.2777 C / 0.6294 ± 0.5479 C | False/False |
| espectre_to_buet | transformer | 0.1395 ± 0.0579 C / 0.3333 ± 0.5774 C / 0.3076 ± 0.5327 C | 0.2345 ± 0.0335 C / 0.7426 ± 0.2188 C / 0.6431 ± 0.1371 C | False/False |

## Seed-paired B minus A

Material means ≥0.05 absolute F1. All paired metrics use identical true-class support; primary A/B use the same original window ids.

| Split | Model | Classes | F1 delta | Empty FP delta | Static recall delta | Paired seeds |
|---|---|---|---|---|---|---|
| buet_loso | cnn | 3 | +0.0144 ± 0.0626 C | -0.2405 ± 0.2274 C | -0.1579 ± 0.0126 C | 3 |
| buet_loso | cnn | 4 | -0.0118 ± 0.0443 C | +0.2198 ± 0.4481 C | N/A | 3 |
| buet_loso | cnn_transformer | 3 | -0.0245 ± 0.1090 C | +0.0268 ± 0.4959 C | +0.0901 ± 0.1763 C | 3 |
| buet_loso | cnn_transformer | 4 | +0.0999 ± 0.0707 C | +0.0970 ± 0.3048 C | N/A | 3 |
| buet_loso | logistic | 3 | +0.0583 C | -0.0929 C | +0.0435 C | 1 |
| buet_loso | logistic | 4 | +0.0787 C | +0.0805 C | N/A | 1 |
| buet_loso | tcn | 3 | -0.0981 ± 0.1397 C | +0.1662 ± 0.0732 C | +0.0963 ± 0.3357 C | 3 |
| buet_loso | tcn | 4 | -0.0530 ± 0.0237 C | -0.2178 ± 0.3067 C | N/A | 3 |
| buet_loso | transformer | 3 | +0.0336 ± 0.1696 C | -0.0671 ± 0.2877 C | -0.0492 ± 0.2083 C | 3 |
| buet_loso | transformer | 4 | +0.0604 ± 0.1466 C | -0.2322 ± 0.4343 C | N/A | 3 |
| buet_to_espectre | cnn | 3 | -0.1421 ± 0.1702 C | -0.1317 ± 0.2280 C | -0.2436 ± 0.5110 C | 3 |
| buet_to_espectre | cnn_transformer | 3 | -0.1491 ± 0.0467 C | -0.5758 ± 0.4986 C | -0.2631 ± 0.1875 C | 3 |
| buet_to_espectre | logistic | 3 | +0.0610 C | -0.8934 C | -0.0841 C | 1 |
| buet_to_espectre | tcn | 3 | -0.1591 ± 0.2715 C | -0.0763 ± 0.1629 C | -0.0132 ± 0.5988 C | 3 |
| buet_to_espectre | transformer | 3 | +0.0549 ± 0.0488 C | +0.2894 ± 0.5013 C | +0.3766 ± 0.4796 C | 3 |
| espectre_loeo | cnn | 3 | -0.0440 ± 0.0434 C | -0.3929 ± 0.3843 C | -0.0992 ± 0.0021 C | 3 |
| espectre_loeo | cnn_transformer | 3 | -0.0549 ± 0.0327 C | -0.4023 ± 0.6963 C | +0.0286 ± 0.0779 C | 3 |
| espectre_loeo | logistic | 3 | +0.0683 C | -0.0972 C | +0.0828 C | 1 |
| espectre_loeo | tcn | 3 | -0.0320 ± 0.0804 C | -0.1567 ± 0.5196 C | +0.1410 ± 0.1195 C | 3 |
| espectre_loeo | transformer | 3 | -0.0535 ± 0.0629 C | +0.0199 ± 0.6174 C | +0.0180 ± 0.3374 C | 3 |
| espectre_to_buet | cnn | 3 | -0.0122 ± 0.1143 C | -0.1142 ± 0.1978 C | +0.4928 ± 0.4796 C | 3 |
| espectre_to_buet | cnn_transformer | 3 | -0.0995 ± 0.2143 C | -0.0013 ± 0.0023 C | +0.2893 ± 0.6190 C | 3 |
| espectre_to_buet | logistic | 3 | +0.0136 C | +0.0000 C | +0.0295 C | 1 |
| espectre_to_buet | tcn | 3 | +0.0376 ± 0.1399 C | +0.1726 ± 0.2990 C | -0.0336 ± 0.0665 C | 3 |
| espectre_to_buet | transformer | 3 | +0.0950 ± 0.0416 C | +0.4090 ± 0.7658 C | +0.3344 ± 0.6281 C | 3 |

## Empty sessions beside window false presence

Each cell: mean majority-nonempty / mean scored empty RECEIVER RECORDINGS across seeds; then window FP. Strict majority means >50%; a tie is not a failed session. Longer sessions get one session vote. Exact per-seed counts and counts merging BUET's paired receivers into physical sessions are in summary.json. All and heuristic-matched populations are separate; unsupported empties are never counted as successful.

| Split | Model | A all | A matched | B all | B matched |
|---|---|---|---|---|---|
| buet_loso | cnn | 18/18 C; FP 1.0000 ± 0.0000 C | 18/18 C; FP 1.0000 ± 0.0000 C | 13.6667/18 C; FP 0.7595 ± 0.2274 C | 13.6667/18 C; FP 0.7585 ± 0.2291 C |
| buet_loso | cnn_transformer | 13.3333/18 C; FP 0.7430 ± 0.1944 C | 13.3333/18 C; FP 0.7421 ± 0.1959 C | 14/18 C; FP 0.7699 ± 0.3048 C | 14/18 C; FP 0.7705 ± 0.3036 C |
| buet_loso | heuristic | 3/18 C; FP 0.1639 C | 3/18 C; FP 0.1639 C | 3/18 C; FP 0.1639 C | 3/18 C; FP 0.1639 C |
| buet_loso | logistic | 5/18 C; FP 0.3251 C | 5/18 C; FP 0.3279 C | 4/18 C; FP 0.2322 C | 4/18 C; FP 0.2361 C |
| buet_loso | tcn | 13.6667/18 C; FP 0.7688 ± 0.0902 C | 13.6667/18 C; FP 0.7694 ± 0.0906 C | 16.6667/18 C; FP 0.9350 ± 0.0580 C | 16.6667/18 C; FP 0.9344 ± 0.0583 C |
| buet_loso | transformer | 16.3333/18 C; FP 0.9061 ± 0.1177 C | 16.3333/18 C; FP 0.9060 ± 0.1179 C | 15/18 C; FP 0.8390 ± 0.1959 C | 15/18 C; FP 0.8393 ± 0.1961 C |
| buet_to_espectre | cnn | 2.33333/3 C; FP 0.7544 ± 0.3182 C | 2.33333/3 C; FP 0.7542 ± 0.3200 C | 1.66667/3 C; FP 0.6228 ± 0.5433 C | 1.66667/3 C; FP 0.6234 ± 0.5438 C |
| buet_to_espectre | cnn_transformer | 2.66667/3 C; FP 0.9530 ± 0.0735 C | 2.66667/3 C; FP 0.9536 ± 0.0723 C | 1.33333/3 C; FP 0.3772 ± 0.5433 C | 1.33333/3 C; FP 0.3766 ± 0.5438 C |
| buet_to_espectre | heuristic | 2/3 C; FP 0.8924 C | 2/3 C; FP 0.8924 C | 2/3 C; FP 0.8924 C | 2/3 C; FP 0.8924 C |
| buet_to_espectre | logistic | 2/3 C; FP 0.9060 C | 2/3 C; FP 0.9051 C | 0/3 C; FP 0.0125 C | 0/3 C; FP 0.0127 C |
| buet_to_espectre | tcn | 2.66667/3 C; FP 0.7429 ± 0.4157 C | 2.66667/3 C; FP 0.7416 ± 0.4178 C | 2/3 C; FP 0.6667 ± 0.5774 C | 2/3 C; FP 0.6667 ± 0.5774 C |
| buet_to_espectre | transformer | 2.33333/3 C; FP 0.7106 ± 0.5013 C | 2.33333/3 C; FP 0.7099 ± 0.5024 C | 3/3 C; FP 1.0000 ± 0.0000 C | 3/3 C; FP 1.0000 ± 0.0000 C |
| espectre_loeo | cnn | 2.33333/3 C; FP 0.8140 ± 0.0759 C | 2.33333/3 C; FP 0.8143 ± 0.0760 C | 1.66667/3 C; FP 0.4211 ± 0.3929 C | 1.66667/3 C; FP 0.4198 ± 0.3954 C |
| espectre_loeo | cnn_transformer | 2/3 C; FP 0.8213 ± 0.2063 C | 2/3 C; FP 0.8228 ± 0.2051 C | 1.66667/3 C; FP 0.4190 ± 0.4977 C | 1.66667/3 C; FP 0.4177 ± 0.4988 C |
| espectre_loeo | heuristic | 2/3 C; FP 0.8924 C | 2/3 C; FP 0.8924 C | 2/3 C; FP 0.8924 C | 2/3 C; FP 0.8924 C |
| espectre_loeo | logistic | 3/3 C; FP 0.8527 C | 3/3 C; FP 0.8513 C | 1/3 C; FP 0.7555 C | 1/3 C; FP 0.7595 C |
| espectre_loeo | tcn | 2.66667/3 C; FP 0.9112 ± 0.1538 C | 2.66667/3 C; FP 0.9114 ± 0.1535 C | 2.66667/3 C; FP 0.7544 ± 0.4253 C | 2.66667/3 C; FP 0.7532 ± 0.4275 C |
| espectre_loeo | transformer | 2/3 C; FP 0.7346 ± 0.2677 C | 2/3 C; FP 0.7352 ± 0.2674 C | 2.66667/3 C; FP 0.7544 ± 0.4253 C | 2.66667/3 C; FP 0.7532 ± 0.4275 C |
| espectre_to_buet | cnn | 14/14 C; FP 1.0000 ± 0.0000 C | 14/14 C; FP 1.0000 ± 0.0000 C | 12.6667/14 C; FP 0.8858 ± 0.1978 C | 12.6667/14 C; FP 0.8861 ± 0.1973 C |
| espectre_to_buet | cnn_transformer | 14/14 C; FP 1.0000 ± 0.0000 C | 14/14 C; FP 1.0000 ± 0.0000 C | 14/14 C; FP 0.9987 ± 0.0023 C | 14/14 C; FP 0.9986 ± 0.0024 C |
| espectre_to_buet | heuristic | 7/14 C; FP 0.4979 C | 7/14 C; FP 0.4979 C | 7/14 C; FP 0.4979 C | 7/14 C; FP 0.4979 C |
| espectre_to_buet | logistic | 14/14 C; FP 1.0000 C | 14/14 C; FP 1.0000 C | 14/14 C; FP 1.0000 C | 14/14 C; FP 1.0000 C |
| espectre_to_buet | tcn | 9.33333/14 C; FP 0.6667 ± 0.5774 C | 9.33333/14 C; FP 0.6667 ± 0.5774 C | 11.6667/14 C; FP 0.8393 ± 0.2783 C | 11.6667/14 C; FP 0.8397 ± 0.2777 C |
| espectre_to_buet | transformer | 4.66667/14 C; FP 0.3333 ± 0.5774 C | 4.66667/14 C; FP 0.3333 ± 0.5774 C | 10.3333/14 C; FP 0.7424 ± 0.2206 C | 10.3333/14 C; FP 0.7426 ± 0.2188 C |

## BUET four-class: NOT VALIDATED

One sit session per subject. No score validates sit/stand recognition.

| Split | Model | Rep | Macro-F1 | Status |
|---|---|---|---|---|
| buet_loso | cnn | A | 0.3279 ± 0.0427 C | NOT VALIDATED |
| buet_loso | cnn_transformer | A | 0.3005 ± 0.0286 C | NOT VALIDATED |
| buet_loso | logistic | A | 0.5039 C | NOT VALIDATED |
| buet_loso | tcn | A | 0.3490 ± 0.0652 C | NOT VALIDATED |
| buet_loso | transformer | A | 0.2524 ± 0.0858 C | NOT VALIDATED |
| buet_loso | cnn | B | 0.3161 ± 0.0106 C | NOT VALIDATED |
| buet_loso | cnn_transformer | B | 0.4003 ± 0.0540 C | NOT VALIDATED |
| buet_loso | logistic | B | 0.5826 C | NOT VALIDATED |
| buet_loso | tcn | B | 0.2961 ± 0.0498 C | NOT VALIDATED |
| buet_loso | transformer | B | 0.3127 ± 0.1031 C | NOT VALIDATED |

## Scope and compact schema

A uses50 consecutive 5 Hz firmware reports: eight log1p power bins, jitter, jitterSlow and its availability mask. B uses trusted-subcarrier amplitude,32 bands and200 device-clock-resampled 20 Hz samples. Both use10 s windows/2.5 s stride and per-window scalar amplitude normalization; the first5 s are warmup. BUET holds out subjects with RX pairs together and disjoint round-robin empty sessions; ESPectre holds out environments. Validation and cross-dataset selection stay in training groups, with the explicitly reserved empty calibration protocol.

summary.json retains configuration, source/catalogue hashes, ONNX parity, errors, inventory label×group×receiver counts, split label counts, duplicate counts, all/matched seed-mean metrics, per-class precision/recall, summed confusion matrices, session counts and resources. There are no raw arrays, weights, recording-id lists or training histories in the compact outputs.

False presences/hour counts overlapping window DECISIONS per stride-based empty time, not independent alert episodes. Macro-F1 includes all requested classes; absent-class precision/recall are zero. Static-recall improvements require scored static support.

Latency median_ms is the median of measured fit medians; p95_upper_ms is the maximum measured fit p95, not a reconstructible global percentile. Parameter ranges and maximum recorded training process RSS are retained. R2 cached timing profiles are deduplicated.

See EXPERIMENTS.md for drift, transport loss and reference adaptation. Calibration recordings are excluded from target scoring; unseen validation rooms reserve an empty calibration outside validation scoring. Reference shapes never use a scored test/validation recording.

Source JSON files remain unchanged under runs/wifi-har/full-reports/. Their SHA256s are stored in the compact files. The compactor reads only the two supplied JSON files; it does not read CSI, archived Markdown, checkpoints or catalogues and does not retrain.
