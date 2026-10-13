# Offline knife ensemble results, 2026-10-13

Three actual public-data fine-tunes failed to improve knife-v2; see
`public-knife-training-results-20261013.md`. Codex and real Claude Code then
tested complementary inference with the already shipped COCO YOLO26s. This is
not a fourth training run. Its held-out gain is modest; production remains
knife-v2 and Imou accuracy is unverified.

## Method and validation

Only raw COCO class 43 is exposed with xywh. Claude verified a Gather-only ONNX
view; Codex independently proved bitwise equality on an actual native VAL image
with production letterboxing. The committed evaluator uses an equivalent Python
session view, avoiding another copy of the 38 MB model. Hashes remain:

- knife-v2: `e664c528720a3c8a85c0caff76877023dfc6185c0bec155ff2934d439ba50d81`.
- COCO: `4aa95db2bd9d72e5fc1740b4a93e18dfcf0d773b8e872d598a6651675f9d37a9`.

Every baseline detection above 0.20 remains. Auxiliary overlaps with baseline
are removed at intersection-over-smaller >0.45. Both models apply their own
production NMS. Source thresholds precede scoring; another model's larger raw
score cannot remove baseline evidence. The actual `CocoKnifeView` code path was
also verified on a native VAL tensor: its output equals raw xywh/class43 slicing
bit-for-bit, maximum absolute difference zero. This evaluates full-frame detectors,
not the entire live alert/pose/person-crop pipeline.

Small development pilot: 47/120 -> 76/120 positive images found, both false
alarms on 2/120 negatives, web recall unchanged. Full 1,293-image VAL required
raising auxiliary threshold to **0.90** to match baseline's false-knife rate:
357/787 -> 368/787 positives, 17/506 negative alarms unchanged. VAL includes
generic COCO pretraining overlap and 13 positive/two negative legacy synthetic
examples; training used none. This pilot was not quoted as unseen accuracy.

## One locked TEST

Thresholds were fixed before the single native TEST run, with no TEST sweep or
retuning. The bundle records 899 actual derived TRAIN rows and 4,222 base
training rows, with all missing dHashes recovered from SHA-verified originals.
The defined fine-tuning provenance checks find zero cross-split group, exact
hash or <=2-bit copies; this does not certify independence from all generic
pretraining. TEST has no synthetic images and uses COCO val2017.

| Measure | knife-v2 / 0.20 | Retained baseline + COCO / 0.90 |
|---|---:|---:|
| Positive images found | 287/690 (41.6%) | 298/690 (43.2%) |
| Negatives with false knife | 25/472 (5.3%) | 26/472 (5.5%) |
| Lab | 56/57 (98.2%) | 56/57 (98.2%) |
| Web | 160/447 (35.8%) | 162/447 (36.2%) |
| Open Images | 39/62 (62.9%) | 45/62 (72.6%) |
| Open Images train-source | 31/61 (50.8%) | 34/61 (55.7%) |
| COCO at hand | 1/63 (1.6%) | 1/63 (1.6%) |
| Matched boxes | 297/834 (35.6%) | 309/834 (37.1%) |
| Box precision | 71.6% | 71.9% |
| Large-box recall | 31.2% | 33.5% |
| Small-box recall | 46.6% | 46.6% |
| Tiny-box recall | 34.8% | 34.8% |

Eleven more positive images cost one additional negative-image false alarm.
Gains mainly concern large knives and stock photos; many knives remain missed.
Negative-image rate excludes false boxes on positive images; those are counted
in box precision. No browser/runtime throughput claim is made.

## Gate and usable code

The separate ensemble research bar was defined before full VAL/TEST: strict
aggregate improvement, non-regression in each represented kind/size and total
box recall, false-knife rate within one point of baseline. It passes, recorded
as `PUBLIC_ENSEMBLE_BETTER` for offline research. The original standalone gate
is unchanged and reports **NOT_BETTER**, since lab recall is equal. This does
not activate a model or change dashboard thresholds/alerts.

CLI: `training/detect_knife_ensemble.py`; evaluator: `training/evaluate_knife_ensemble.py`;
compact profile: `training/knife_ensemble_profile.json`; commands:
`docs/offline-knife-ensemble.md`. The image CLI was actually run with the TEST
profile on a selected public VAL photo: orange boxes find both knives, while
the retained blue knife-v2 box on a pistol magazine is false. This example is
illustrative, not an accuracy sample.

Full caches/reports, channel parity proof, run logs, selected-image provenance,
preview and Claude's independent reviews remain outside Git under the
workstation's `reports/knife-public-training-20261012/`. No private camera image,
new Imou capture, cloud account change or paid compute was used.

Claude independently rescored the saved VAL/TEST predictions and reproduced all
reported numbers and threshold selection. It found a future-run guard gap: a
VAL lock was not bound to the current dataset manifest. That is fixed before
reuse, covered by a regression test that rejects a different corpus before
loading models/writing cache. Leakage is also checked before inference now.
The current measured pair used the same manifest and was unaffected. Numerical
scoring/inference did not change, and TEST was not rerun. The compact profile
retains the evaluator hash that actually produced its measured report.
