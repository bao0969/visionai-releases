# WIFI-V3-T3 desk-session development report

- Weak desk-activity labels, one site, one board; not stationary-person validation; no vacancy claim.
- Recent input includes typing micro-motion; desk_present is weak evidence of a person, not a stationary label.
- locked_away means the desk user likely left, while others may remain. The recorder treats OpenInputDesktop failure as locked, so access failures can create locked_away labels.
- idle_long is unlocked long idle: it mixes leaving and sitting still reading. It is descriptive and a separate secondary comparison, never merged with locked_away.
- Firmware 0.6.0 has no boot id: counter resets infer boots; an old replay run and identical reboot are indistinguishable; a final known pair is deduplicated without evidence of continued reset.
- Clock mapping assumes nonnegative USB latency and a constant board/host offset per boot; drift and host clock jumps are unmeasured.
- Overlapping windows and long segments are dependent; a block embargo does not guarantee independent visits.
- Heuristic replay is causal online adaptation on the entire stream, including test blocks; it uses no desk labels.
- Time-only and shuffle checks are necessary diagnostics, never causal proof or a production promotion gate by themselves.

## Protocol

Labels: nearest earlier desk sample, age <=3 s. Unlocked idle <120 s is desk_present; locked is locked_away; unlocked idle >=600 s is idle_long; otherwise ambiguous.
Exclude ambiguous/unlabelled. Arrival guard: first 30 s of desk_present after locked_away, idle_long, or unlabelled (also capture start). Each locked_away run excludes first 120 s. idle_long has no guard.
Ambiguous idle is not a departure: present -> ambiguous -> present never restarts the arrival guard. An existing arrival deadline carries across a brief ambiguous interval. Missing desk samples restart arrival guards.
A: 8 log1p power bins, jitter, slow jitter and availability mask; normalize_window; 10 s / 2.5 s stride, 50 reports, gaps <=400 ms.
Windows stay in one label segment, clock epoch and wall-clock block. Leave-one-BLOCK-out; any training window overlapping the +/-10 min embargo is removed.
Automatic engine calibration starts at first report; refinements stay on and baseline survives reboot/gap continuity breaks, as in monitor.ts.
CNN seeds 17/29/43, logistic seed17; T1 models/optimizer, T2 fixed final epochs, no held-out tuning. Threshold 0.5.
Time-only logistic sees hour-of-day and minutes since capture start only; its scaling is fit on training windows.

## Capture and confounds

Reports: 137590; desk samples: 28585; windows: 3458.
Raw label counts: {'desk_present': 8272, 'locked_away': 0, 'idle_long': 121433, 'ambiguous': 7867, 'unlabelled': 18}. Eligible: {'desk_present': 8202, 'locked_away': 0, 'idle_long': 121433}. Exclusions: {'unlabelled': 18, 'physical_guard': 70, 'ambiguous': 7867}.
Recorder/clock diagnostics: {}. Clock epochs: 1.
ABAB per comparison: {'primary': {'classes': ('locked_away', 'desk_present'), 'alternations': 0, 'sequence': ['desk_present']}, 'secondary': {'classes': ('idle_long', 'desk_present'), 'alternations': 1, 'sequence': ['desk_present', 'idle_long']}}. Fewer than 3 alternations cannot contain A-B-A-B; a third class or unlabelled gap breaks the chain.
Hour of day uses fixed UTC offset 420 minutes; counts below are eligible report points, not independent visits.

| Hour | desk_present | locked_away | idle_long |
| --- | ---: | ---: | ---: |
| 00 | 0 | 0 | 263 |
| 16 | 8202 | 0 | 0 |
| 17 | 0 | 0 | 16635 |
| 18 | 0 | 0 | 17112 |
| 19 | 0 | 0 | 17151 |
| 20 | 0 | 0 | 17281 |
| 21 | 0 | 0 | 17399 |
| 22 | 0 | 0 | 17792 |
| 23 | 0 | 0 | 17800 |

## Descriptive features

Report points, not independent visits. Raw includes physical guards; after_guards excludes them and all ambiguous/unlabelled points. Missing features remain null. Descriptive only, never fitted into any model.
Per-report raw power / mean power; RMS to the unit-mean average raw-power shape of the first guard-eligible desk_present segment and boot.
Shape reference (null if unavailable): {'segment': 3, 'boot': 0}.

| Class | Scope | Reports | Mean jitter | Mean jitterSlow | Mean shape distance |
| --- | --- | ---: | --- | --- | --- |
| desk_present | raw | 8272 | 0.0929004272132362 | 0.11441440717029448 | 0.2863901460738439 |
| desk_present | after_guards | 8202 | 0.09322924648150456 | 0.11488269121447027 | 0.2867693318699565 |
| locked_away | raw | 0 | None | None | None |
| locked_away | after_guards | 0 | None | None | None |
| idle_long | raw | 121433 | 0.03712315968149604 | 0.038718601999781714 | 0.3057291458247944 |
| idle_long | after_guards | 121433 | 0.03712315968149604 | 0.038718601999781714 | 0.3057291458247944 |
| ambiguous | raw | 7867 | 0.0904457124217119 | 0.10406253400237686 | 0.28737849072487776 |
| ambiguous | after_guards | 0 | None | None | None |
| unlabelled | raw | 18 | 0.017460555555555552 | 0.01989222222222222 | 0.2016974519476198 |
| unlabelled | after_guards | 0 | None | None | None |
Distribution counts/std/quantiles and raw hour counts for every class are in report.json. These summaries are never model inputs.

## Primary: desk_present vs locked_away

Weak desk presence vs locked session
Status: missing window class: locked_away. Missing raw report classes: ['locked_away']. Missing window classes: ['locked_away'].
out-of-block predictions concatenated; one-class folds have null AUC; pooled AUC can reflect between-block shifts
Confusion rows=actual, columns=predicted, order=[locked_away, desk_present]. Undefined metrics are null.

| Model:seed or unit | n | AUC | Recall locked_away | Recall desk_present | Confusion |
| --- | ---: | --- | --- | --- | --- |
| time_only:17 | 0 | None | None | None | [[0, 0], [0, 0]] |
| logistic:17 | 0 | None | None | None | [[0, 0], [0, 0]] |
| cnn:17 | 0 | None | None | None | [[0, 0], [0, 0]] |
| cnn:29 | 0 | None | None | None | [[0, 0], [0, 0]] |
| cnn:43 | 0 | None | None | None | [[0, 0], [0, 0]] |
| Heuristic report points | 8027 | None | None | 0.9874174660520743 | [[0, 0], [101, 7926]] |
| Heuristic matched windows | 236 | None | None | 0.9830508474576272 | [[0, 0], [4, 232]] |

CSI must beat time-only pooled AUC: {'logistic:17': None, 'cnn:17': None, 'cnn:29': None, 'cnn:43': None}.
whole-segment label permutation on identical windows/folds/embargo; logistic and CNN seed17; fixed seeds, no cherry-picking
Shuffle status: insufficient segments/classes; requires >=4 scored segments and both classes. Results: {'logistic:17': {'scorable_permutations': 0, 'mean_auc': None, 'auc_range': None, 'near_chance': None}, 'cnn:17': {'scorable_permutations': 0, 'mean_auc': None, 'auc_range': None, 'near_chance': None}}.
Necessary diagnostics pass: False.
Scored blocks: 0/2; blocks sharing train/test segments: 1.
Heuristic missing eligible classes: ['locked_away']; excluded unready eligible reports: 175.

## Secondary: desk_present vs idle_long

Exploratory desk presence vs unlocked long idle, which mixes absence and still reading; not absence truth
Status: scored. Missing raw report classes: []. Missing window classes: [].
out-of-block predictions concatenated; one-class folds have null AUC; pooled AUC can reflect between-block shifts
Confusion rows=actual, columns=predicted, order=[idle_long, desk_present]. Undefined metrics are null.

| Model:seed or unit | n | AUC | Recall idle_long | Recall desk_present | Confusion |
| --- | ---: | --- | --- | --- | --- |
| time_only:17 | 3458 | 0.9712632601455532 | 0.7083333333333334 | 1.0 | [[2278, 938], [0, 242]] |
| logistic:17 | 3458 | 0.9692575346408454 | 0.9682835820895522 | 0.6033057851239669 | [[3114, 102], [96, 146]] |
| cnn:17 | 3458 | 0.7102658196620205 | 0.974502487562189 | 0.045454545454545456 | [[3134, 82], [231, 11]] |
| cnn:29 | 3458 | 0.1809264627276839 | 0.9689054726368159 | 0.05371900826446281 | [[3116, 100], [229, 13]] |
| cnn:43 | 3458 | 0.16798368693721474 | 0.9732587064676617 | 0.049586776859504134 | [[3130, 86], [230, 12]] |
| Heuristic report points | 127647 | 0.7886092513340124 | 0.5898010366159505 | 0.9874174660520743 | [[70552, 49068], [101, 7926]] |
| Heuristic matched windows | 3320 | 0.8658611147750005 | 0.7389753566796369 | 0.9830508474576272 | [[2279, 805], [4, 232]] |

CSI must beat time-only pooled AUC: {'logistic:17': False, 'cnn:17': False, 'cnn:29': False, 'cnn:43': False}.
whole-segment label permutation on identical windows/folds/embargo; logistic and CNN seed17; fixed seeds, no cherry-picking
Shuffle status: measured. Results: {'logistic:17': {'scorable_permutations': 3, 'mean_auc': 0.9708230006199629, 'auc_range': [0.9708230006199629, 0.9708230006199629], 'near_chance': None}, 'cnn:17': {'scorable_permutations': 3, 'mean_auc': 0.9631509609423435, 'auc_range': [0.9631509609423434, 0.9631509609423434], 'near_chance': None}}.
Necessary diagnostics pass: False.
Scored blocks: 17/17; blocks sharing train/test segments: 16.
Heuristic missing eligible classes: []; excluded unready eligible reports: 1988.

## Full-rate heuristic per class

boolean engine presence; threshold 0.5, presence => desk_present; absence => comparison class (weak proxy only, idle_long is not absence truth)
Shares use calibrated usable reports; raw includes guards. after_guards excludes ambiguous/unlabelled.

| Weak class | Scope | Reports | PRESENCE | MOTION/HIGH MOTION | Any presence |
| --- | --- | ---: | --- | --- | --- |
| desk_present | raw | 8073 | 0.4306949089557785 | 0.5560510343119038 | 0.9867459432676824 |
| desk_present | after_guards | 8027 | 0.43092064283044723 | 0.556496823221627 | 0.9874174660520743 |
| locked_away | raw | 0 | None | None | None |
| locked_away | after_guards | 0 | None | None | None |
| idle_long | raw | 119620 | 0.34522655074402275 | 0.06497241264002675 | 0.4101989633840495 |
| idle_long | after_guards | 119620 | 0.34522655074402275 | 0.06497241264002675 | 0.4101989633840495 |
| ambiguous | raw | 7867 | 0.48786068386932757 | 0.5012075759501716 | 0.9890682598194992 |
| ambiguous | after_guards | 0 | None | None | None |
| unlabelled | raw | 0 | None | None | None |
| unlabelled | after_guards | 0 | None | None | None |

Automatic refinements: 18. One full chronological replay is reused by both comparisons.
Report-point and overlapping-window denominators differ; per-block/model counts and metrics are in report.json.
Shuffle target mean AUC 0.5 +/-0.1 over >=5 scorable permutations; elevated scores flag temporal/segment confounding or leakage.
Skipped folds, one-class folds, absent classes and unready engine states remain explicit; no fabricated chance result.
Weak desk-activity labels, one site, one board; not stationary-person validation; no vacancy claim.
