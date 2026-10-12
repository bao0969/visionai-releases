# Public knife data audit, 2026-10-12

The owner asked Codex and Claude Code to independently train from public
internet/Git data without further Imou capture. This explicitly resumes that
work. Claude Code performed separate data/source and implementation reviews;
Codex built datasets, ran the real CPU training jobs, and fixed review findings.
Media, source responses, diagnostics, checkpoints and full logs stay outside Git
under the workstation's `reports/knife-public-training-20261012/` artifact tree.

## Sources actually checked

| Source | Inspection and outcome |
|---|---|
| [OD-WeaponDetection](https://github.com/ari-dasci/OD-WeaponDetection) | Already represented in the local public corpus; source groups, split provenance and labels reused, not counted as newly discovered data. |
| [Open Images V7](https://storage.googleapis.com/openimages/web/index.html) / [COCO](https://cocodataset.org/) | Already downloaded public positives and confusers; publisher image terms retained. No private camera or synthetic source in the bounded pilot. |
| [Subh775/WeaponDetection](https://huggingface.co/datasets/Subh775/WeaponDetection) | Rejected. All 9,657 metadata rows scanned: seven TRAIN, 196 VAL, zero TEST rows under the three declared knife category IDs. 203 actual images downloaded for audit, 9.49 MB. Real dimensions matched metadata, but 70/283 knife boxes were out of bounds. All four geometrically valid TRAIN boxes were visually on rifles/handguns/background, not knives. 22 distinct images reviewed; no correct knife annotation found in that sample. No examples imported into training. |
| [chocochip119/hazard](https://huggingface.co/datasets/chocochip119/hazard) | Metadata/card inspected; publisher states source and redistribution terms are undocumented. Archive not used. |
| [Kaggle weapon dataset](https://www.kaggle.com/datasets/ankan1998/weapon-detection-dataset) | Public metadata accessible; no clear license and derivative of already used data. No new training download. |
| [NTU knife Roboflow project](https://universe.roboflow.com/ntu-82zfi/knife-detection-ba4h3) | Public page inspected; export requires account/API access not available in this run. Not counted as acquired training data. Other mirrors were blocked or could not be verified. |

HF source revision audited: `4d890abee5b4fbdfac310cf83122f70b05657b57`.
An invalid public box does not become useful training merely because its
coordinates can be normalized. Class remapping, geometry and actual contents
must agree. No source code/model pickle from these candidate repositories ran.

## Corrected defects and integrity

- Claude inspected 40 derivative label transforms and independently verified
  original split/group/hash protection. An ambiguous crop could keep a tiny
  fragment of a second known knife as a positive label. `safe_crop` now falls
  back to the full frame rather than silently dropping that surviving label.
  Two real crops required fallback in the clean data.
- An Open Images TRAIN photo of forks was labelled as two knives. Its exact
  image SHA is now an explicit training-only quarantine entry; validation/test
  examples are not removed because a model finds them difficult.
- A stratified 30-image public TRAIN sample, six per source, was visually
  reviewed by Claude after regeneration. No additional semantic defect found
  in this bounded sample; this is not an exhaustive annotation certification.
- The original corpus manifest SHA is
  `ec4f14be533e828f24685e89142567a89389fbf6b3d98cd399e4e170cb7d7441`.
  Every original VAL/TEST group/hash remains protected during sampling and
  augmentation, including holdouts not in the 240-image pilot.
- One local VAL file had changed bytes. Publisher `knife_71.jpg`, Git blob
  `32b861b15072ebe348d124604014496a73c4980e`, was recovered with exact protected
  SHA `a15a6d5fdad7a9b54c146e52e086c9029a56607cb6dbc4c9b81401e957c99251`.
  No holdout hash or annotation was rewritten; the original source stayed intact.
- Claude found the old knife-v2 ancestry omitted dHashes on 305 Open Images
  TRAIN files. The evaluator bundle now fills missing values from SHA-verified
  source bytes and fails if unavailable. 279 existed in the current corpus;
  the remaining 26 were recovered from the publisher, all exact SHA matches.
  Coverage is now 4,222/4,222 base training rows, plus all 899 actual derivatives.
  VAL/TEST audits have zero cross-split group/hash/near-copy leaks at distance two.

The sources checked did not yield a new usable labelled knife corpus. Real
training therefore uses the audited public sources already available, with a
different sampling/augmentation recipe. Do not describe rejected downloads or
derived crops as additional independent labelled examples. Commands and
evaluation rules: `docs/public-knife-training.md`.
