# Knife recognition experiment, 2026-10-14

**More knives found, but too many additional false alarms. Neither new profile
qualifies for automatic alerts or production promotion.** Production keeps the
existing knife-v2 weights and threshold. No new Imou capture was used.

## Fixed configurations and development result

Real Claude Code and Codex investigated actual public VAL misses. The previous
offline ensemble's exact-negative-count calibration forced COCO knife confidence
to 0.90. Reusing the already shipped COCO YOLO26s at 0.20 recovered many more
knives. A four-corner 60%-width/height crop experiment then enlarged objects,
without consulting labels or person/hand boxes during inference. Only COCO
class 43 is exposed, never person/phone confidence.

Knife-v2 0.20 evidence is retained. Full-frame COCO 0.20 is fixed; VAL selects a
tile threshold from 0.20..0.90 or disables tiles. The declared research tolerance
is up to one percentage point more negative-image false alarms than baseline;
integer VAL count limit is 17 + floor(0.01 * 506) = **22**. This replaces the
previous exact-count *calibration* rule explicitly; the legacy promotion gate is
unchanged and separately reported. VAL selected tile confidence **0.45**.

| Native VAL | Knife images found / 787 | Negative images with false knife / 506 | Box precision |
|---|---:|---:|---:|
| knife-v2 0.20 | 357 (45.36%) | 17 (3.36%) | 79.48% |
| retained baseline + full COCO 0.20 | 455 (57.81%) | 21 (4.15%) | 76.10% |
| same full frames + COCO tiles 0.45 | 464 (58.96%) | 22 (4.35%) | 73.96% |

Tiles add nine positive images over the full-frame ensemble and one negative
alarm, at four extra COCO model calls per image. Web improves only 283 -> 290/519;
many gains are kitchen/stock-photo knives, not weapon-video recognition.
VAL includes COCO train2017 pretraining overlap and 13 positive/two negative
legacy synthetic samples; it is development evidence. No new model was trained
in this experiment. Earlier actual public-data training attempts remain rejected.

## One new locked TEST

The previously used native TEST was not swept or retuned. Official COCO
annotations and source images produced a **new 117-positive/400-negative**
holdout, selected before predictions. Every remaining eligible knife image was
included; knife-free confuser negatives were seeded. Old groups/source images,
SHA copies and <=2-bit dHash copies were excluded, including original parents
of transformed training crops. Source images/labels were checked; all 517 image
dimensions match official metadata. A separate parent-protection audit found
minimum dHash distance **8**, no known copy/group/hash leak. This does not certify
independence from every generic pretraining/model-selection decision.

Both fixed arms were already present in the measured driver before TEST, including
the full-frame ablation. TEST used VAL-locked 0.45 without a threshold sweep.

| Fresh COCO TEST | Knife images found / 117 | Negative images with false knife / 400 | Box precision | Matched boxes / 212 |
|---|---:|---:|---:|---:|
| knife-v2 0.20 | 4 (3.42%) | 23 (5.75%) | 12.90% | 4 |
| retained baseline + full COCO 0.20 | 60 (51.28%) | 37 (9.25%) | 48.15% | 65 |
| same full frames + COCO tiles 0.45 | 63 (53.85%) | 42 (10.50%) | 45.45% | 70 |

The allowable negative count was **27**. Both arms exceed it. The tile research
verdict is **NOT_QUALIFIED**; the legacy gate is **DATA_GAP** (this COCO-only set
has no lab/web/Open Images slices) and its false-rate check also fails. Larger
recall is a measured tradeoff, not a safe release. A false box elsewhere on a
positive image does not count as correctly finding its knife (IoU >=0.5).
Negative-image alarm rate excludes false boxes on positive images; box precision
reports those errors separately.

Tiny-object box recall remains low: 0 -> 12/101 (11.88%). Large knives improve
3 -> 39/68, small 1 -> 19/43. These figures concern public COCO object boxes,
not deployment-camera accuracy or a person holding/threatening with a knife.

## Usable research code and runtime

`docs/offline-knife-sliced.md` documents the evaluator, new-holdout builder and
local-image CLI. Two measured review profiles are committed:

- `training/knife_sliced_profile.json`: two full-frame calls plus four COCO crops.
- `training/knife_fullframe_review_profile.json`: the predefined two-call arm.

Both are **NOT_QUALIFIED**, require `--research`, and enable no alerts. A real
CLI smoke on a selected public VAL cheese-cutting image found its knife using
the full COCO model where knife-v2 had no box. The full-frame call took **0.59 s**
on this i5-1235U CPU; the six-call version **1.58 s**, excluding session creation.
These are single-image measurements, not browser/WebGPU or CCTV throughput.
The sliced preview may contain additional wrong/duplicate candidates; it is an
illustration, not an accuracy sample.

The full VAL run recorded mean 2.51 s/image for four crops with two concurrent
workers and cached full frames. Fresh TEST recorded 4.19 s/image for six calls
with four concurrent CPU workers. These concurrency-dependent times are not
single-stream latency claims. Four extra calls buy little additional recall here.

## Diagnosis and data quality

Claude's initial secondary analysis mistakenly counted any alarm anywhere on a
positive image as a correct knife. Codex caught it; Claude corrected/retracted
407/525/417 and independently reproduced the real VAL 357/455/368 figures.
The committed evaluators always used box matching and their results were
unaffected. A regression test now explicitly rejects the any-box-anywhere error.

Twelve deterministic true-miss overlays show held blades with near-zero scores,
confident but oversized boxes, crowded knives and questionable labels. This is a
small diagnostic sample, not a prevalence estimate. Existing VAL/TEST recordings
cannot be mined for additional TRAIN frames; that would leak their recording.
Source-specific missed appearances and consistent whole-object annotations need
attention before another costly training run.

After TEST, six deterministic *additional* full-frame negative alarms were
visually inspected without editing labels or thresholds. Clear spoon/cutlery
confusions occur; some other cases have ambiguous/unannotated utensils. A raw
class-competition diagnostic found five of six images still had a top-class knife
anchor, so merely requiring knife to beat other COCO classes is not a complete
fix. No diagnostic result is relabeled into a passing TEST result.

The supplied `visionai_knife_only_filter.zip` was safely extracted and statically
read: three source/document/test files, **no images/checkpoints**, no code executed.
It prepares labels, not a better model. Positive-only output still needs hard
negatives; publisher splits need recording-group checks. Its BILINEAR dHash
must not be mixed with the corpus's LANCZOS hashes without recomputation.
Its default also excludes `cleaver` with the optional machete group; ontology
needs verification before discarding large chopping knives.

A bounded primary-source audit of [Dangerous Items on Zenodo](https://zenodo.org/records/16422779)
read 2,161,593 archive bytes using honored HTTP ranges, not the whole 1.4 GB ZIP.
Publisher metadata declares CC BY 4.0; a sampled stock knife has a Shutterstock
watermark, so original-image provenance is unresolved. The ZIP directory has
16,965 entries and no YAML/class legend. Four paired numeric-label samples were
retrieved; two were actually visually inspected by Codex (stock knife class 1,
camera-like long blade class 0). This is not a verified complete class mapping.
Stripping `A<number>_` from JPEG names yields **759 possible parent families**
across publisher train/val/test splits. This is tentative filename evidence,
not a verified byte/recording audit, but random publisher splits cannot be trusted
as independent evidence. None of this source was used to train/evaluate a model.

## Provenance and checks

Measured driver: **b15f7c7**, with its exact source snapshot saved outside Git;
both numerical reports retain its actual evaluator SHA. Later guards additionally
verify holdout dHashes, protect original crop parents in the evaluator itself,
bind ensemble/decoder/slicing dependencies, and permit LF/CRLF code portability.
Numerical inference/scoring did not change and TEST was not rerun. Current
holdouts independently passed the stronger parent/hash audit. Profile runtime
hashes cover unchanged inference code; original report/cache hashes remain.

Full caches, reports, source receipts, reviewed sample manifests, raw media and
Claude's correction/failure analysis stay outside Git in the workstation's
`reports/knife-public-training-20261012/`. No new private camera image, cloud GPU
account, paid compute, model activation or server-secret change was involved.

Claude independently rescored both completed VAL/TEST prediction caches and
matched every compared metric, research check and legacy-gate field. It also
reviewed the guard-only diff against b15f7c7 and confirmed unchanged numerics.
Local verification: **208 tests + 40 subtests**, full Ruff, model-manifest
integrity and secret guard. GitHub workflows are checked on the final commit.
