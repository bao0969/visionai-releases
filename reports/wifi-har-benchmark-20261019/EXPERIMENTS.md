# Wi-Fi HAR: compact drift, uplink and reference experiments

**Reviewer acceptance pending. Public-data only; no site validation.**

Public datasets use S3/C3/C5/C6/ESP32 receivers in other rooms, not the owner's ESP32-C6 site. BUET is unlicensed; ESPectre is GPL-3.0. Evaluation only: **no weights or derived models may ship**.

**CONFOUNDED: BUET empties were in one 15-minute block, sit/stand 16-93 minutes later, and nine of twelve walks approximately 4.7 days earlier (phase 2); ESPectre empties mostly differ in date from same-date static/motion pairs. Capture chronology is reviewer-provided pc_monotonic_ns evidence; this code does not independently remeasure the raw CSV chronology. Neither corpus establishes stationary-person detection. Negative controls test learnable drift; failure of a small control model cannot remove the known design confound.**

C beside a presence score, delta or session count means CONFOUNDED. Mean ± sample SD is across seeds after pooling disjoint folds inside each seed. One-seed SD is unavailable, not zero. Confusion matrices sum seeds and folds; repeated windows across seeds are not independent samples.

## Answers

- (a) No: 0/40 eligible primary learned model/representation/protocol rows beat the heuristic on BOTH lower empty window FP and higher static recall on identical heuristic-supported windows. All per-row rates and empty-session counts are in the tables. These are seed-mean comparisons, not significance tests or stationary-person evidence; all presence scores are CONFOUNDED.
- (b) B reaches ≥5 pp macro-F1 gain over A in 5/20 primary model/protocol pairs. 0/5 models do so in EVERY reported primary protocol (none); this is the definition of consistent used here. B−A ranges -0.1591 to +0.0950 C. This does not establish a hardware limit or validate a richer uplink at the owner's site.
- (c) A-ref: F1 improves in 11/20 pairs; lower empty FP AND higher static recall in 3/20; F1 delta range -0.2029 to +0.1350 C; B-ref: F1 improves in 10/20 pairs; lower empty FP AND higher static recall in 3/20; F1 delta range -0.2117 to +0.1057 C. Exact matched plain/reference arms use the same support, training budget and seeds. Reference conditioning remains capture-confounded; it cannot establish motionless-person detection.
- (d) A25−A macro-F1: mean -0.0061 C across 20 model/protocol pairs; range -0.1562 to +0.0726 C; 3/20 lose ≥5 pp; A50m−A macro-F1: mean -0.0255 C across 20 model/protocol pairs; range -0.2640 to +0.0762 C; 5/20 lose ≥5 pp. Negative deltas mean uplink loss cost. All paired arms use post-aligned source windows; 25-report/5 s inputs and masked 10 s inputs normalize delivered reports only. Calibration is held fixed. Confounded public-data gains alone do not justify permanent 4 s posting; a labelled site cadence trial is required.
- (e) buet_empty_time: 2/10 positive rows; highest-AUC example A/logistic F1=0.7594, AUC=0.8690; buet_stand_block: 2/10 positive rows; highest-AUC example B/logistic F1=0.7547, AUC=0.7554; espectre_empty_date: 0/10 positive rows; highest-AUC example A/logistic F1=0.4330, AUC=0.4405. Positive means seed-mean pooled AUC≥0.65 AND F1≥0.60. Empty-block/date positives demonstrate learnable recording nuisance with no occupancy change. Stand-block positives also conflate position with time; some ESPectre dates also change rooms. All BUET and ESPectre empty/static figures remain CONFOUNDED by the known capture design even when a negative-control model is not positive.

## Run r2-full-20261019

Status: **COMPLETED; CONFOUNDED; REVIEW PENDING**; quick=False; training fits=1170; wall seconds=659.1869999999981. Quick runs are smoke diagnostics only. Configuration and resources are retained in experiments.json.

### Drift controls

Each arm shows macro-F1 / saved pooled probability AUC / positive flag. Binary labels are capture blocks/dates, not occupancy. Positive requires pooled seed-mean AUC≥0.65 AND F1≥0.60. Individual single-class LOSO-fold AUC is undefined; the saved AUC is pooled across held-out predictions. Stand block also changes position; some ESPectre dates also change room.

| Control | Model | A: F1 / AUC / positive | B: F1 / AUC / positive |
|---|---|---|---|
| buet_empty_time | cnn | 0.4106 ± 0.1130 / 0.3114 ± 0.2291 / False | 0.3320 ± 0.0024 / 0.4450 ± 0.3412 / False |
| buet_empty_time | cnn_transformer | 0.1471 ± 0.1696 / 0.1627 ± 0.2386 / False | 0.5648 ± 0.0780 / 0.7273 ± 0.3028 / False |
| buet_empty_time | logistic | 0.7594 / 0.8690 / True | 0.6744 / 0.6502 / True |
| buet_empty_time | tcn | 0.3197 ± 0.0223 / 0.3049 ± 0.0760 / False | 0.5291 ± 0.0238 / 0.5513 ± 0.2042 / False |
| buet_empty_time | transformer | 0.2590 ± 0.1301 / 0.3535 ± 0.3079 / False | 0.4212 ± 0.2780 / 0.3717 ± 0.3773 / False |
| buet_stand_block | cnn | 0.4040 ± 0.0472 / 0.5379 ± 0.0460 / False | 0.4076 ± 0.0409 / 0.4514 ± 0.0382 / False |
| buet_stand_block | cnn_transformer | 0.3827 ± 0.0103 / 0.4501 ± 0.0792 / False | 0.3767 ± 0.0000 / 0.5153 ± 0.0296 / False |
| buet_stand_block | logistic | 0.6141 / 0.7184 / True | 0.7547 / 0.7554 / True |
| buet_stand_block | tcn | 0.4017 ± 0.0431 / 0.4755 ± 0.0583 / False | 0.4791 ± 0.0723 / 0.5171 ± 0.0329 / False |
| buet_stand_block | transformer | 0.4098 ± 0.0572 / 0.4528 ± 0.0269 / False | 0.4851 ± 0.1075 / 0.5193 ± 0.0196 / False |
| espectre_empty_date | cnn | 0.2081 ± 0.1144 / 0.2012 ± 0.1016 / False | 0.3594 ± 0.0000 / 0.2811 ± 0.0358 / False |
| espectre_empty_date | cnn_transformer | 0.3340 ± 0.1338 / 0.3192 ± 0.1119 / False | 0.3399 ± 0.0202 / 0.2768 ± 0.0614 / False |
| espectre_empty_date | logistic | 0.4330 / 0.4405 / False | 0.3806 / 0.1779 / False |
| espectre_empty_date | tcn | 0.3209 ± 0.0398 / 0.4065 ± 0.0492 / False | 0.2679 ± 0.1184 / 0.3154 ± 0.1219 / False |
| espectre_empty_date | transformer | 0.2936 ± 0.1636 / 0.3175 ± 0.1711 / False | 0.3449 ± 0.1239 / 0.2464 ± 0.1268 / False |

### Uplink headline

Each arm shows macro-F1 / empty window FP / static recall on all its supported windows. Original primary-A and heuristic comparisons use exactly common windows and are stored as mean vectors and seed-paired deltas in experiments.json.

| Protocol | Model | A | A25 | A50m |
|---|---|---|---|---|
| buet_loso | cnn | 0.2124 ± 0.0614 C / 1.0000 ± 0.0000 C / 0.3852 ± 0.4916 C | 0.1938 ± 0.0930 C / 0.6667 ± 0.5774 C / 0.0889 ± 0.1540 C | 0.2135 ± 0.0582 C / 0.8333 ± 0.2887 C / 0.5037 ± 0.5000 C |
| buet_loso | cnn_transformer | 0.1860 ± 0.0531 C / 0.4370 ± 0.5118 C / 0.4019 ± 0.5281 C | 0.2471 ± 0.0633 C / 0.8926 ± 0.1860 C / 0.9519 ± 0.0834 C | 0.2053 ± 0.0778 C / 0.5556 ± 0.5092 C / 0.5648 ± 0.5124 C |
| buet_loso | logistic | 0.5410 C / 0.2778 C / 0.2722 C | 0.3849 C / 0.0222 C / 0.0222 C | 0.2771 C / 1.0000 C / 0.5722 C |
| buet_loso | tcn | 0.1834 ± 0.0600 C / 0.0741 ± 0.1283 C / 0.1204 ± 0.1425 C | 0.1544 ± 0.0294 C / 0.0889 ± 0.1540 C / 0.0370 ± 0.0463 C | 0.1748 ± 0.0310 C / 1.0000 ± 0.0000 C / 0.3333 ± 0.5774 C |
| buet_loso | transformer | 0.1755 ± 0.0323 C / 0.6667 ± 0.5774 C / 0.0463 ± 0.0802 C | 0.2347 ± 0.0267 C / 0.9074 ± 0.1604 C / 0.4833 ± 0.5008 C | 0.2324 ± 0.0380 C / 1.0000 ± 0.0000 C / 0.7315 ± 0.4651 C |
| buet_to_espectre | cnn | 0.1902 ± 0.1569 C / 0.6667 ± 0.5774 C / 0.1923 ± 0.3149 C | 0.1856 ± 0.1495 C / 0.6667 ± 0.5774 C / 0.1798 ± 0.2932 C | 0.2240 ± 0.0610 C / 1.0000 ± 0.0000 C / 0.6667 ± 0.5774 C |
| buet_to_espectre | cnn_transformer | 0.2338 ± 0.1148 C / 0.5926 ± 0.5251 C / 0.2390 ± 0.2271 C | 0.2418 ± 0.0159 C / 0.6790 ± 0.4436 C / 0.7121 ± 0.2720 C | 0.2667 ± 0.0130 C / 1.0000 ± 0.0000 C / 0.9362 ± 0.1106 C |
| buet_to_espectre | logistic | 0.2949 C / 0.9506 C / 0.1890 C | 0.2405 C / 1.0000 C / 0.1377 C | 0.2139 C / 0.2963 C / 0.0726 C |
| buet_to_espectre | tcn | 0.1939 ± 0.1379 C / 0.3786 ± 0.5424 C / 0.2144 ± 0.2178 C | 0.2167 ± 0.1527 C / 0.3786 ± 0.5424 C / 0.2528 ± 0.2235 C | 0.1888 ± 0.0610 C / 1.0000 ± 0.0000 C / 0.3333 ± 0.5774 C |
| buet_to_espectre | transformer | 0.1835 ± 0.0809 C / 0.6667 ± 0.5774 C / 0.3204 ± 0.4689 C | 0.2078 ± 0.0739 C / 1.0000 ± 0.0000 C / 0.1919 ± 0.2762 C | 0.2583 ± 0.0755 C / 0.9547 ± 0.0784 C / 0.4856 ± 0.5006 C |
| espectre_loeo | cnn | 0.2108 ± 0.0879 C / 0.9547 ± 0.0784 C / 0.2491 ± 0.2093 C | 0.2003 ± 0.0867 C / 0.9547 ± 0.0784 C / 0.2445 ± 0.2019 C | 0.2685 ± 0.0252 C / 0.9547 ± 0.0784 C / 0.5741 ± 0.3443 C |
| espectre_loeo | cnn_transformer | 0.2543 ± 0.0528 C / 0.9095 ± 0.0784 C / 0.2787 ± 0.2172 C | 0.2456 ± 0.0484 C / 0.8642 ± 0.0000 C / 0.2224 ± 0.1507 C | 0.2501 ± 0.0422 C / 1.0000 ± 0.0000 C / 0.5465 ± 0.2109 C |
| espectre_loeo | logistic | 0.4529 C / 1.0000 C / 0.4793 C | 0.4230 C / 0.9877 C / 0.4305 C | 0.2530 C / 1.0000 C / 0.2678 C |
| espectre_loeo | tcn | 0.2185 ± 0.0776 C / 0.7119 ± 0.3873 C / 0.2616 ± 0.1669 C | 0.1968 ± 0.0761 C / 0.6667 ± 0.3681 C / 0.1840 ± 0.1526 C | 0.2947 ± 0.1101 C / 0.6708 ± 0.3350 C / 0.2749 ± 0.3041 C |
| espectre_loeo | transformer | 0.2280 ± 0.0243 C / 0.9547 ± 0.0784 C / 0.1560 ± 0.0309 C | 0.2201 ± 0.0120 C / 0.9506 ± 0.0855 C / 0.1652 ± 0.0502 C | 0.2703 ± 0.0828 C / 0.7572 ± 0.4205 C / 0.3233 ± 0.2098 C |
| espectre_to_buet | cnn | 0.2182 ± 0.0000 C / 1.0000 ± 0.0000 C / 1.0000 ± 0.0000 C | 0.2908 ± 0.1258 C / 1.0000 ± 0.0000 C / 1.0000 ± 0.0000 C | 0.2182 ± 0.0000 C / 1.0000 ± 0.0000 C / 1.0000 ± 0.0000 C |
| espectre_to_buet | cnn_transformer | 0.2012 ± 0.0293 C / 1.0000 ± 0.0000 C / 0.6667 ± 0.5774 C | 0.2000 ± 0.0315 C / 1.0000 ± 0.0000 C / 0.6667 ± 0.5774 C | 0.1372 ± 0.0539 C / 0.3333 ± 0.5774 C / 0.2926 ± 0.5068 C |
| espectre_to_buet | logistic | 0.4895 C / 1.0000 C / 0.7056 C | 0.3886 C / 1.0000 C / 0.4444 C | 0.2301 C / 1.0000 C / 0.8833 C |
| espectre_to_buet | tcn | 0.1808 ± 0.0647 C / 0.6667 ± 0.5774 C / 0.6667 ± 0.5774 C | 0.2083 ± 0.0977 C / 0.6667 ± 0.5774 C / 0.4093 ± 0.5241 C | 0.1442 ± 0.0330 C / 0.6667 ± 0.5774 C / 0.0000 ± 0.0000 C |
| espectre_to_buet | transformer | 0.1251 ± 0.0330 C / 0.3333 ± 0.5774 C / 0.0000 ± 0.0000 C | 0.1712 ± 0.0697 C / 0.6143 ± 0.5378 C / 0.0056 ± 0.0096 C | 0.1434 ± 0.0647 C / 0.3333 ± 0.5774 C / 0.3333 ± 0.5774 C |

Seed-paired F1 / empty FP / static recall deltas versus the matched plain arm (candidate minus plain):

| Protocol | Model | A25 minus plain | A50m minus plain |
|---|---|---|---|
| buet_loso | cnn | -0.0185 ± 0.0517 C / -0.3333 ± 0.5774 C / -0.2963 ± 0.5571 C | +0.0012 ± 0.0696 C / -0.1667 ± 0.2887 C / +0.1185 ± 0.6142 C |
| buet_loso | cnn_transformer | +0.0611 ± 0.0532 C / +0.4556 ± 0.5059 C / +0.5500 ± 0.5074 C | +0.0193 ± 0.1014 C / +0.1185 ± 0.7635 C / +0.1630 ± 0.7266 C |
| buet_loso | logistic | -0.1562 C / -0.2556 C / -0.2500 C | -0.2640 C / +0.7222 C / +0.3000 C |
| buet_loso | tcn | -0.0290 ± 0.0532 C / +0.0148 ± 0.0257 C / -0.0833 ± 0.1492 C | -0.0086 ± 0.0877 C / +0.9259 ± 0.1283 C / +0.2130 ± 0.6885 C |
| buet_loso | transformer | +0.0592 ± 0.0558 C / +0.2407 ± 0.6720 C / +0.4370 ± 0.4307 C | +0.0569 ± 0.0609 C / +0.3333 ± 0.5774 C / +0.6852 ± 0.4306 C |
| buet_to_espectre | cnn | -0.0045 ± 0.0078 C / +0.0000 ± 0.0000 C / -0.0125 ± 0.0217 C | +0.0338 ± 0.1564 C / +0.3333 ± 0.5774 C / +0.4743 ± 0.4901 C |
| buet_to_espectre | cnn_transformer | +0.0080 ± 0.1209 C / +0.0864 ± 0.7384 C / +0.4731 ± 0.4991 C | +0.0329 ± 0.1019 C / +0.4074 ± 0.5251 C / +0.6971 ± 0.3233 C |
| buet_to_espectre | logistic | -0.0544 C / +0.0494 C / -0.0513 C | -0.0810 C / -0.6543 C / -0.1164 C |
| buet_to_espectre | tcn | +0.0227 ± 0.0388 C / +0.0000 ± 0.0000 C / +0.0384 ± 0.0764 C | -0.0051 ± 0.1974 C / +0.6214 ± 0.5424 C / +0.1189 ± 0.7715 C |
| buet_to_espectre | transformer | +0.0244 ± 0.0136 C / +0.3333 ± 0.5774 C / -0.1285 ± 0.1945 C | +0.0748 ± 0.1548 C / +0.2881 ± 0.6203 C / +0.1652 ± 0.9436 C |
| espectre_loeo | cnn | -0.0105 ± 0.0096 C / +0.0000 ± 0.0000 C / -0.0046 ± 0.0125 C | +0.0576 ± 0.0946 C / +0.0000 ± 0.1358 C / +0.3250 ± 0.1809 C |
| espectre_loeo | cnn_transformer | -0.0087 ± 0.0199 C / -0.0453 ± 0.0784 C / -0.0563 ± 0.0689 C | -0.0043 ± 0.0950 C / +0.0905 ± 0.0784 C / +0.2678 ± 0.4200 C |
| espectre_loeo | logistic | -0.0299 C / -0.0123 C / -0.0488 C | -0.2000 C / +0.0000 C / -0.2115 C |
| espectre_loeo | tcn | -0.0217 ± 0.0094 C / -0.0453 ± 0.0784 C / -0.0776 ± 0.0705 C | +0.0762 ± 0.1873 C / -0.0412 ± 0.5921 C / +0.0134 ± 0.3712 C |
| espectre_loeo | transformer | -0.0079 ± 0.0342 C / -0.0041 ± 0.1420 C / +0.0092 ± 0.0809 C | +0.0423 ± 0.0863 C / -0.1975 ± 0.3421 C / +0.1673 ± 0.1992 C |
| espectre_to_buet | cnn | +0.0726 ± 0.1258 C / +0.0000 ± 0.0000 C / +0.0000 ± 0.0000 C | +0.0000 ± 0.0000 C / +0.0000 ± 0.0000 C / +0.0000 ± 0.0000 C |
| espectre_to_buet | cnn_transformer | -0.0013 ± 0.0022 C / +0.0000 ± 0.0000 C / +0.0000 ± 0.0000 C | -0.0640 ± 0.0468 C / -0.6667 ± 0.5774 C / -0.3741 ± 0.5455 C |
| espectre_to_buet | logistic | -0.1009 C / +0.0000 C / -0.2611 C | -0.2594 C / +0.0000 C / +0.1778 C |
| espectre_to_buet | tcn | +0.0275 ± 0.0477 C / +0.0000 ± 0.0000 C / -0.2574 ± 0.4458 C | -0.0366 ± 0.0317 C / +0.0000 ± 0.0000 C / -0.6667 ± 0.5774 C |
| espectre_to_buet | transformer | +0.0461 ± 0.0801 C / +0.2810 ± 0.4866 C / +0.0056 ± 0.0096 C | +0.0183 ± 0.0861 C / +0.0000 ± 1.0000 C / +0.3333 ± 0.5774 C |

### Reference headline

Each arm shows macro-F1 / empty window FP / static recall on all its supported windows. Original primary-A and heuristic comparisons use exactly common windows and are stored as mean vectors and seed-paired deltas in experiments.json.

| Protocol | Model | A | A-ref | B | B-ref |
|---|---|---|---|---|---|
| buet_loso | cnn | 0.3931 ± 0.0915 C / 0.8896 ± 0.1912 C / 0.6716 ± 0.3041 C | 0.4480 ± 0.0575 C / 0.6197 ± 0.5309 C / 0.4287 ± 0.3821 C | 0.3984 ± 0.0723 C / 0.7617 ± 0.2518 C / 0.7286 ± 0.1430 C | 0.4752 ± 0.0863 C / 0.4317 ± 0.4520 C / 0.3470 ± 0.3110 C |
| buet_loso | cnn_transformer | 0.3687 ± 0.0288 C / 0.7126 ± 0.4532 C / 0.4446 ± 0.4812 C | 0.5037 ± 0.0304 C / 0.6295 ± 0.5039 C / 0.6195 ± 0.3956 C | 0.3818 ± 0.0451 C / 0.8929 ± 0.1050 C / 0.4282 ± 0.2699 C | 0.3913 ± 0.0788 C / 0.6492 ± 0.3342 C / 0.4496 ± 0.4921 C |
| buet_loso | logistic | 0.6497 C / 0.5705 C / 0.6003 C | 0.6608 C / 0.2393 C / 0.4704 C | 0.7252 C / 0.4164 C / 0.6513 C | 0.6745 C / 0.3377 C / 0.5132 C |
| buet_loso | tcn | 0.3481 ± 0.0376 C / 0.6077 ± 0.3886 C / 0.3920 ± 0.3275 C | 0.3404 ± 0.1268 C / 0.5661 ± 0.5129 C / 0.5822 ± 0.5087 C | 0.3470 ± 0.0397 C / 0.8601 ± 0.2423 C / 0.5323 ± 0.1548 C | 0.3800 ± 0.1419 C / 0.7770 ± 0.3862 C / 0.6623 ± 0.3372 C |
| buet_loso | transformer | 0.3169 ± 0.1194 C / 0.8885 ± 0.1931 C / 0.7527 ± 0.2140 C | 0.3936 ± 0.1010 C / 0.7902 ± 0.1828 C / 0.6787 ± 0.3180 C | 0.3640 ± 0.0385 C / 0.9672 ± 0.0291 C / 0.6996 ± 0.0579 C | 0.3965 ± 0.1617 C / 0.8710 ± 0.1773 C / 0.7845 ± 0.2663 C |
| buet_to_espectre | cnn | 0.2830 ± 0.0901 C / 0.7099 ± 0.5024 C / 0.4554 ± 0.3984 C | 0.2424 ± 0.0537 C / 0.6667 ± 0.4695 C / 0.2011 ± 0.1526 C | 0.1216 ± 0.0537 C / 0.3333 ± 0.5774 C / 0.0224 ± 0.0388 C | 0.1766 ± 0.0970 C / 0.5802 ± 0.5189 C / 0.1338 ± 0.2317 C |
| buet_to_espectre | cnn_transformer | 0.2954 ± 0.0418 C / 0.9135 ± 0.1498 C / 0.6299 ± 0.2540 C | 0.2477 ± 0.0617 C / 0.8270 ± 0.1498 C / 0.3220 ± 0.3570 C | 0.1558 ± 0.0718 C / 0.3333 ± 0.5774 C / 0.0658 ± 0.0869 C | 0.2350 ± 0.0537 C / 0.9135 ± 0.1498 C / 0.3934 ± 0.5017 C |
| buet_to_espectre | logistic | 0.2844 C / 0.9684 C / 0.1719 C | 0.2958 C / 1.0000 C / 0.2940 C | 0.3148 C / 0.0127 C / 0.0000 C | 0.3244 C / 0.1139 C / 0.0000 C |
| buet_to_espectre | tcn | 0.2136 ± 0.0498 C / 0.3766 ± 0.5438 C / 0.0756 ± 0.0669 C | 0.2327 ± 0.1133 C / 0.6624 ± 0.4767 C / 0.2672 ± 0.4069 C | 0.1988 ± 0.1198 C / 0.6234 ± 0.5438 C / 0.4106 ± 0.5234 C | 0.1202 ± 0.0641 C / 0.2901 ± 0.5024 C / 0.0115 ± 0.0200 C |
| buet_to_espectre | transformer | 0.2447 ± 0.0864 C / 0.7099 ± 0.5024 C / 0.4342 ± 0.4883 C | 0.2389 ± 0.0446 C / 0.6297 ± 0.4166 C / 0.2326 ± 0.1012 C | 0.2729 ± 0.0360 C / 1.0000 ± 0.0000 C / 0.6667 ± 0.3939 C | 0.2377 ± 0.0207 C / 0.6234 ± 0.5438 C / 0.1773 ± 0.0500 C |
| espectre_loeo | cnn | 0.2074 ± 0.0118 C / 0.9568 ± 0.0749 C / 0.1804 ± 0.1096 C | 0.2377 ± 0.0653 C / 0.8703 ± 0.0000 C / 0.2262 ± 0.0555 C | 0.2239 ± 0.0174 C / 0.5063 ± 0.4275 C / 0.3318 ± 0.1310 C | 0.1528 ± 0.0203 C / 0.7532 ± 0.4275 C / 0.1338 ± 0.0013 C |
| espectre_loeo | cnn_transformer | 0.2057 ± 0.0311 C / 0.8217 ± 0.0840 C / 0.1763 ± 0.0800 C | 0.2577 ± 0.0203 C / 0.9568 ± 0.0749 C / 0.3464 ± 0.1402 C | 0.2735 ± 0.0225 C / 0.7511 ± 0.4257 C / 0.4217 ± 0.2016 C | 0.2019 ± 0.0400 C / 1.0000 ± 0.0000 C / 0.4915 ± 0.2578 C |
| espectre_loeo | logistic | 0.4664 C / 0.3924 C / 0.3276 C | 0.2634 C / 0.9778 C / 0.1907 C | 0.4532 C / 0.1361 C / 0.1989 C | 0.3688 C / 0.8006 C / 0.1526 C |
| espectre_loeo | tcn | 0.2398 ± 0.0495 C / 0.6667 ± 0.3757 C / 0.1648 ± 0.0639 C | 0.2079 ± 0.0914 C / 0.9568 ± 0.0749 C / 0.1914 ± 0.2207 C | 0.2322 ± 0.0083 C / 0.7099 ± 0.5024 C / 0.4354 ± 0.2421 C | 0.1836 ± 0.0465 C / 0.4631 ± 0.3526 C / 0.0670 ± 0.0889 C |
| espectre_loeo | transformer | 0.1856 ± 0.0717 C / 0.9135 ± 0.0749 C / 0.2679 ± 0.3298 C | 0.2469 ± 0.0265 C / 0.9568 ± 0.0749 C / 0.3347 ± 0.0877 C | 0.2368 ± 0.1348 C / 0.2162 ± 0.0749 C / 0.2160 ± 0.3037 C | 0.2258 ± 0.0106 C / 0.5063 ± 0.4275 C / 0.2613 ± 0.1184 C |
| espectre_to_buet | cnn | 0.3003 ± 0.1429 C / 1.0000 ± 0.0000 C / 0.9978 ± 0.0038 C | 0.2984 ± 0.1408 C / 1.0000 ± 0.0000 C / 0.9561 ± 0.0402 C | 0.1818 ± 0.0312 C / 1.0000 ± 0.0000 C / 0.3333 ± 0.5774 C | 0.2324 ± 0.0253 C / 1.0000 ± 0.0000 C / 0.8695 ± 0.2260 C |
| espectre_to_buet | cnn_transformer | 0.2837 ± 0.0895 C / 1.0000 ± 0.0000 C / 0.5428 ± 0.4374 C | 0.1673 ± 0.0061 C / 1.0000 ± 0.0000 C / 0.0049 ± 0.0085 C | 0.1805 ± 0.0645 C / 0.6667 ± 0.5774 C / 0.6667 ± 0.5774 C | 0.2158 ± 0.0050 C / 0.9747 ± 0.0438 C / 0.6667 ± 0.5774 C |
| espectre_to_buet | logistic | 0.4396 C / 1.0000 C / 0.5658 C | 0.2907 C / 1.0000 C / 0.2056 C | 0.4734 C / 1.0000 C / 0.6612 C | 0.2617 C / 1.0000 C / 0.1497 C |
| espectre_to_buet | tcn | 0.2091 ± 0.1299 C / 0.6667 ± 0.5774 C / 0.1382 ± 0.2393 C | 0.2548 ± 0.1704 C / 0.6667 ± 0.5774 C / 0.6639 ± 0.5750 C | 0.1959 ± 0.0230 C / 1.0000 ± 0.0000 C / 0.6206 ± 0.5419 C | 0.1625 ± 0.0559 C / 0.6667 ± 0.5774 C / 0.3333 ± 0.5774 C |
| espectre_to_buet | transformer | 0.1788 ± 0.0630 C / 0.6667 ± 0.5774 C / 0.6546 ± 0.5672 C | 0.2614 ± 0.1253 C / 1.0000 ± 0.0000 C / 0.6667 ± 0.5774 C | 0.1060 ± 0.0000 C / 0.0000 ± 0.0000 C / 0.0000 ± 0.0000 C | 0.2117 ± 0.0452 C / 1.0000 ± 0.0000 C / 0.3854 ± 0.5379 C |

Seed-paired F1 / empty FP / static recall deltas versus the matched plain arm (candidate minus plain):

| Protocol | Model | A-ref minus plain | B-ref minus plain |
|---|---|---|---|
| buet_loso | cnn | +0.0549 ± 0.1484 C / -0.2699 ± 0.6272 C / -0.2429 ± 0.0837 C | +0.0768 ± 0.1274 C / -0.3301 ± 0.3890 C / -0.3816 ± 0.1690 C |
| buet_loso | cnn_transformer | +0.1350 ± 0.0039 C / -0.0831 ± 0.8539 C / +0.1749 ± 0.5793 C | +0.0095 ± 0.0619 C / -0.2437 ± 0.4386 C / +0.0214 ± 0.7617 C |
| buet_loso | logistic | +0.0111 C / -0.3311 C / -0.1299 C | -0.0507 C / -0.0787 C / -0.1382 C |
| buet_loso | tcn | -0.0077 ± 0.1641 C / -0.0415 ± 0.7244 C / +0.1902 ± 0.7791 C | +0.0330 ± 0.1279 C / -0.0831 ± 0.5490 C / +0.1299 ± 0.3691 C |
| buet_loso | transformer | +0.0767 ± 0.1776 C / -0.0984 ± 0.1704 C / -0.0740 ± 0.1051 C | +0.0325 ± 0.1652 C / -0.0962 ± 0.1554 C / +0.0850 ± 0.2586 C |
| buet_to_espectre | cnn | -0.0405 ± 0.1331 C / -0.0432 ± 0.8735 C / -0.2543 ± 0.5175 C | +0.0549 ± 0.1478 C / +0.2468 ± 1.0876 C / +0.1114 ± 0.2533 C |
| buet_to_espectre | cnn_transformer | -0.0477 ± 0.0202 C / -0.0865 ± 0.1498 C / -0.3079 ± 0.5247 C | +0.0791 ± 0.1072 C / +0.5802 ± 0.5189 C / +0.3276 ± 0.5533 C |
| buet_to_espectre | logistic | +0.0114 C / +0.0316 C / +0.1221 C | +0.0096 C / +0.1013 C / +0.0000 C |
| buet_to_espectre | tcn | +0.0191 ± 0.1602 C / +0.2859 ± 0.6212 C / +0.1916 ± 0.4734 C | -0.0787 ± 0.1837 C / -0.3333 ± 1.0444 C / -0.3991 ± 0.5297 C |
| buet_to_espectre | transformer | -0.0058 ± 0.0834 C / -0.0802 ± 0.7970 C / -0.2016 ± 0.4627 C | -0.0352 ± 0.0301 C / -0.3766 ± 0.5438 C / -0.4893 ± 0.4024 C |
| espectre_loeo | cnn | +0.0302 ± 0.0604 C / -0.0865 ± 0.0749 C / +0.0458 ± 0.1016 C | -0.0711 ± 0.0329 C / +0.2468 ± 0.8551 C / -0.1980 ± 0.1300 C |
| espectre_loeo | cnn_transformer | +0.0520 ± 0.0484 C / +0.1350 ± 0.1377 C / +0.1701 ± 0.0602 C | -0.0715 ± 0.0418 C / +0.2489 ± 0.4257 C / +0.0699 ± 0.4382 C |
| espectre_loeo | logistic | -0.2029 C / +0.5854 C / -0.1368 C | -0.0844 C / +0.6646 C / -0.0463 C |
| espectre_loeo | tcn | -0.0319 ± 0.1014 C / +0.2901 ± 0.3065 C / +0.0266 ± 0.2146 C | -0.0486 ± 0.0451 C / -0.2468 ± 0.8551 C / -0.3684 ± 0.1760 C |
| espectre_loeo | transformer | +0.0613 ± 0.0898 C / +0.0432 ± 0.0749 C / +0.0668 ± 0.4019 C | -0.0110 ± 0.1274 C / +0.2901 ± 0.3954 C / +0.0453 ± 0.4174 C |
| espectre_to_buet | cnn | -0.0019 ± 0.2453 C / +0.0000 ± 0.0000 C / -0.0417 ± 0.0438 C | +0.0506 ± 0.0490 C / +0.0000 ± 0.0000 C / +0.5362 ± 0.5039 C |
| espectre_to_buet | cnn_transformer | -0.1164 ± 0.0835 C / +0.0000 ± 0.0000 C / -0.5378 ± 0.4382 C | +0.0353 ± 0.0664 C / +0.3080 ± 0.6005 C / +0.0000 ± 1.0000 C |
| espectre_to_buet | logistic | -0.1489 C / +0.0000 C / -0.3602 C | -0.2117 C / +0.0000 C / -0.5115 C |
| espectre_to_buet | tcn | +0.0458 ± 0.0905 C / +0.0000 ± 1.0000 C / +0.5258 ± 0.5020 C | -0.0334 ± 0.0509 C / -0.3333 ± 0.5774 C / -0.2873 ± 0.4976 C |
| espectre_to_buet | transformer | +0.0827 ± 0.0976 C / +0.3333 ± 0.5774 C / +0.0121 ± 0.0209 C | +0.1057 ± 0.0452 C / +1.0000 ± 0.0000 C / +0.3854 ± 0.5379 C |

### Empty receiver sessions beside window FP

Mean failed/scored empty receiver recordings across seeds; FP is window-pooled. For uplink columns1/2/3 are A/A25/A50m; for reference columns1/2/3/4 are A/A-ref/B/B-ref. Exact all/matched and physically grouped BUET counts are in JSON. All presence figures are C.

| Experiment/protocol | Model | Arm1 | Arm2 | Arm3 | Arm4 |
|---|---|---|---|---|---|
| uplink/buet_loso | cnn | 18/18 C; FP 1.0000 ± 0.0000 C | 12/18 C; FP 0.6667 ± 0.5774 C | 15/18 C; FP 0.8333 ± 0.2887 C |  |
| uplink/buet_loso | cnn_transformer | 8/18 C; FP 0.4370 ± 0.5118 C | 16/18 C; FP 0.8926 ± 0.1860 C | 10/18 C; FP 0.5556 ± 0.5092 C |  |
| uplink/buet_loso | logistic | 4/18 C; FP 0.2778 C | 0/18 C; FP 0.0222 C | 18/18 C; FP 1.0000 C |  |
| uplink/buet_loso | tcn | 1.33333/18 C; FP 0.0741 ± 0.1283 C | 1.66667/18 C; FP 0.0889 ± 0.1540 C | 18/18 C; FP 1.0000 ± 0.0000 C |  |
| uplink/buet_loso | transformer | 12/18 C; FP 0.6667 ± 0.5774 C | 16.3333/18 C; FP 0.9074 ± 0.1604 C | 18/18 C; FP 1.0000 ± 0.0000 C |  |
| uplink/buet_to_espectre | cnn | 2/3 C; FP 0.6667 ± 0.5774 C | 2/3 C; FP 0.6667 ± 0.5774 C | 3/3 C; FP 1.0000 ± 0.0000 C |  |
| uplink/buet_to_espectre | cnn_transformer | 2/3 C; FP 0.5926 ± 0.5251 C | 2/3 C; FP 0.6790 ± 0.4436 C | 3/3 C; FP 1.0000 ± 0.0000 C |  |
| uplink/buet_to_espectre | logistic | 3/3 C; FP 0.9506 C | 3/3 C; FP 1.0000 C | 1/3 C; FP 0.2963 C |  |
| uplink/buet_to_espectre | tcn | 1.33333/3 C; FP 0.3786 ± 0.5424 C | 1.33333/3 C; FP 0.3786 ± 0.5424 C | 3/3 C; FP 1.0000 ± 0.0000 C |  |
| uplink/buet_to_espectre | transformer | 2/3 C; FP 0.6667 ± 0.5774 C | 3/3 C; FP 1.0000 ± 0.0000 C | 3/3 C; FP 0.9547 ± 0.0784 C |  |
| uplink/espectre_loeo | cnn | 2.66667/3 C; FP 0.9547 ± 0.0784 C | 2.66667/3 C; FP 0.9547 ± 0.0784 C | 2.66667/3 C; FP 0.9547 ± 0.0784 C |  |
| uplink/espectre_loeo | cnn_transformer | 2.33333/3 C; FP 0.9095 ± 0.0784 C | 2/3 C; FP 0.8642 ± 0.0000 C | 3/3 C; FP 1.0000 ± 0.0000 C |  |
| uplink/espectre_loeo | logistic | 3/3 C; FP 1.0000 C | 3/3 C; FP 0.9877 C | 3/3 C; FP 1.0000 C |  |
| uplink/espectre_loeo | tcn | 2.33333/3 C; FP 0.7119 ± 0.3873 C | 2/3 C; FP 0.6667 ± 0.3681 C | 2/3 C; FP 0.6708 ± 0.3350 C |  |
| uplink/espectre_loeo | transformer | 2.66667/3 C; FP 0.9547 ± 0.0784 C | 3/3 C; FP 0.9506 ± 0.0855 C | 2.66667/3 C; FP 0.7572 ± 0.4205 C |  |
| uplink/espectre_to_buet | cnn | 14/14 C; FP 1.0000 ± 0.0000 C | 14/14 C; FP 1.0000 ± 0.0000 C | 14/14 C; FP 1.0000 ± 0.0000 C |  |
| uplink/espectre_to_buet | cnn_transformer | 14/14 C; FP 1.0000 ± 0.0000 C | 14/14 C; FP 1.0000 ± 0.0000 C | 4.66667/14 C; FP 0.3333 ± 0.5774 C |  |
| uplink/espectre_to_buet | logistic | 14/14 C; FP 1.0000 C | 14/14 C; FP 1.0000 C | 14/14 C; FP 1.0000 C |  |
| uplink/espectre_to_buet | tcn | 9.33333/14 C; FP 0.6667 ± 0.5774 C | 9.33333/14 C; FP 0.6667 ± 0.5774 C | 9.33333/14 C; FP 0.6667 ± 0.5774 C |  |
| uplink/espectre_to_buet | transformer | 4.66667/14 C; FP 0.3333 ± 0.5774 C | 8.66667/14 C; FP 0.6143 ± 0.5378 C | 4.66667/14 C; FP 0.3333 ± 0.5774 C |  |
| reference/buet_loso | cnn | 16/18 C; FP 0.8896 ± 0.1912 C | 11/18 C; FP 0.6197 ± 0.5309 C | 13.6667/18 C; FP 0.7617 ± 0.2518 C | 7.66667/18 C; FP 0.4317 ± 0.4520 C |
| reference/buet_loso | cnn_transformer | 12.6667/18 C; FP 0.7126 ± 0.4532 C | 11.3333/18 C; FP 0.6295 ± 0.5039 C | 16/18 C; FP 0.8929 ± 0.1050 C | 11.6667/18 C; FP 0.6492 ± 0.3342 C |
| reference/buet_loso | logistic | 11/18 C; FP 0.5705 C | 4/18 C; FP 0.2393 C | 7/18 C; FP 0.4164 C | 5/18 C; FP 0.3377 C |
| reference/buet_loso | tcn | 11/18 C; FP 0.6077 ± 0.3886 C | 10.3333/18 C; FP 0.5661 ± 0.5129 C | 15.3333/18 C; FP 0.8601 ± 0.2423 C | 14/18 C; FP 0.7770 ± 0.3862 C |
| reference/buet_loso | transformer | 16/18 C; FP 0.8885 ± 0.1931 C | 14/18 C; FP 0.7902 ± 0.1828 C | 17.3333/18 C; FP 0.9672 ± 0.0291 C | 15.6667/18 C; FP 0.8710 ± 0.1773 C |
| reference/buet_to_espectre | cnn | 2.33333/3 C; FP 0.7099 ± 0.5024 C | 2/3 C; FP 0.6667 ± 0.4695 C | 1/3 C; FP 0.3333 ± 0.5774 C | 1.33333/3 C; FP 0.5802 ± 0.5189 C |
| reference/buet_to_espectre | cnn_transformer | 2.33333/3 C; FP 0.9135 ± 0.1498 C | 1.66667/3 C; FP 0.8270 ± 0.1498 C | 1/3 C; FP 0.3333 ± 0.5774 C | 2.33333/3 C; FP 0.9135 ± 0.1498 C |
| reference/buet_to_espectre | logistic | 3/3 C; FP 0.9684 C | 3/3 C; FP 1.0000 C | 0/3 C; FP 0.0127 C | 0/3 C; FP 0.1139 C |
| reference/buet_to_espectre | tcn | 1.33333/3 C; FP 0.3766 ± 0.5438 C | 1.66667/3 C; FP 0.6624 ± 0.4767 C | 1.66667/3 C; FP 0.6234 ± 0.5438 C | 0.666667/3 C; FP 0.2901 ± 0.5024 C |
| reference/buet_to_espectre | transformer | 2.33333/3 C; FP 0.7099 ± 0.5024 C | 1.66667/3 C; FP 0.6297 ± 0.4166 C | 3/3 C; FP 1.0000 ± 0.0000 C | 1.66667/3 C; FP 0.6234 ± 0.5438 C |
| reference/espectre_loeo | cnn | 2.66667/3 C; FP 0.9568 ± 0.0749 C | 2/3 C; FP 0.8703 ± 0.0000 C | 2.33333/3 C; FP 0.5063 ± 0.4275 C | 2.66667/3 C; FP 0.7532 ± 0.4275 C |
| reference/espectre_loeo | cnn_transformer | 2/3 C; FP 0.8217 ± 0.0840 C | 2.66667/3 C; FP 0.9568 ± 0.0749 C | 2.66667/3 C; FP 0.7511 ± 0.4257 C | 3/3 C; FP 1.0000 ± 0.0000 C |
| reference/espectre_loeo | logistic | 1/3 C; FP 0.3924 C | 3/3 C; FP 0.9778 C | 1/3 C; FP 0.1361 C | 3/3 C; FP 0.8006 C |
| reference/espectre_loeo | tcn | 2/3 C; FP 0.6667 ± 0.3757 C | 2.66667/3 C; FP 0.9568 ± 0.0749 C | 2.33333/3 C; FP 0.7099 ± 0.5024 C | 2/3 C; FP 0.4631 ± 0.3526 C |
| reference/espectre_loeo | transformer | 2.33333/3 C; FP 0.9135 ± 0.0749 C | 2.66667/3 C; FP 0.9568 ± 0.0749 C | 1.66667/3 C; FP 0.2162 ± 0.0749 C | 2.33333/3 C; FP 0.5063 ± 0.4275 C |
| reference/espectre_to_buet | cnn | 14/14 C; FP 1.0000 ± 0.0000 C | 14/14 C; FP 1.0000 ± 0.0000 C | 14/14 C; FP 1.0000 ± 0.0000 C | 14/14 C; FP 1.0000 ± 0.0000 C |
| reference/espectre_to_buet | cnn_transformer | 14/14 C; FP 1.0000 ± 0.0000 C | 14/14 C; FP 1.0000 ± 0.0000 C | 9.33333/14 C; FP 0.6667 ± 0.5774 C | 13.6667/14 C; FP 0.9747 ± 0.0438 C |
| reference/espectre_to_buet | logistic | 14/14 C; FP 1.0000 C | 14/14 C; FP 1.0000 C | 14/14 C; FP 1.0000 C | 14/14 C; FP 1.0000 C |
| reference/espectre_to_buet | tcn | 9.33333/14 C; FP 0.6667 ± 0.5774 C | 9.33333/14 C; FP 0.6667 ± 0.5774 C | 14/14 C; FP 1.0000 ± 0.0000 C | 9.33333/14 C; FP 0.6667 ± 0.5774 C |
| reference/espectre_to_buet | transformer | 9.33333/14 C; FP 0.6667 ± 0.5774 C | 14/14 C; FP 1.0000 ± 0.0000 C | 0/14 C; FP 0.0000 ± 0.0000 C | 14/14 C; FP 1.0000 ± 0.0000 C |

### Transport and reference coverage

| Scope | Recordings | Posts | Delivered reports/post histogram | Delivered reports | Dropped reports | Paired post windows |
|---|---|---|---|---|---|---|
| all | 190 | 2385 | {"21":190,"25":2195} | 58865 | 53907 | 2195 |
| buet | 78 | 468 | {"21":78,"25":390} | 11388 | 9268 | 390 |
| espectre | 112 | 1917 | {"21":112,"25":1805} | 47477 | 44639 | 1805 |

Queue totals cover each catalogue recording once, not repeated test folds. Deterministic40-line drop-oldest queue, status1 Hz, oldest30 lines/post, retained backlog, initial post+4 s then10 s; no network latency/retries/HTTP duration or final flush. Only contiguous exactly25-report posts enter paired A/A25/A50m arms. A25/A50m normalization never sees missing amplitudes. Post-aligned decisions use10 s in the per-hour denominator; primary/reference use2.5 s.

Reference means use only the exact calibration recording's per-window-normalized amplitude shape. Test uses primary fold.calibration; training uses role-ordered training empties; validation reserves an empty session outside scoring. Missing references drop and count unsupported windows. Plain and reference arms use identical supported data; the additional validation reservation differs from the original primary protocol.

| Fold | Base rep | Train supported/candidate | Val supported/candidate | Test supported/candidate | Test heuristic-matched | Val reserved recordings |
|---|---|---|---|---|---|---|
| buet_loso_S01 | A | 466/466 | 465/465 | 468/468 | 442 | 0 |
| buet_loso_S01 | B | 466/466 | 465/465 | 468/468 | 442 | 0 |
| buet_loso_S02 | A | 468/468 | 466/466 | 465/465 | 439 | 0 |
| buet_loso_S02 | B | 468/468 | 466/466 | 465/465 | 439 | 0 |
| buet_loso_S03 | A | 465/465 | 468/468 | 466/466 | 440 | 0 |
| buet_loso_S03 | B | 465/465 | 468/468 | 466/466 | 440 | 0 |
| espectre_loeo_bedroom | A | 1302/1495 | 969/1165 | 1790/3054 | 1757 | 6 |
| espectre_loeo_bedroom | B | 1302/1495 | 969/1165 | 1790/3054 | 1757 | 6 |
| espectre_loeo_hobby_room | A | 2108/3372 | 471/664 | 969/1165 | 949 | 6 |
| espectre_loeo_hobby_room | B | 2108/3372 | 471/664 | 969/1165 | 949 | 6 |
| espectre_loeo_living_room | A | 1992/2188 | 1790/3054 | 471/664 | 461 | 3 |
| espectre_loeo_living_room | B | 1992/2188 | 1790/3054 | 471/664 | 461 | 3 |
| buet_to_espectre | A | 933/933 | 466/466 | 3230/4883 | 3167 | 0 |
| buet_to_espectre | B | 933/933 | 466/466 | 3230/4883 | 3167 | 0 |
| espectre_to_buet | A | 4100/5560 | 471/664 | 1327/1327 | 1253 | 6 |
| espectre_to_buet | B | 4100/5560 | 471/664 | 1327/1327 | 1253 | 6 |

## Interpretation and reproducibility

Paired deltas are recomputed from saved seed confusion matrices, with equal true-class support and exact saved R2 test-window fingerprints. AUC is copied from the saved pooled probability-based AUC because logits are absent; it cannot be inferred from confusion alone. Other metric ratios and session counts are recomputed; saved redundant mean/SD fields and positive flags are not trusted.

No rows are selected by score or truncated to fit. JSON retains all aggregate rows, per-class mean/SD precision/recall, seed-summed confusion, session counts, resource summaries and matched comparisons. Size/line limits fail explicitly before replacing output files. No raw CSI, weights, recording lists or training histories are included. See README.md for primary results and the shared generated Answers.
