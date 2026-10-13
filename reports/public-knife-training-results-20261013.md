# Public knife training results, 2026-10-13

Three real local CPU experiments completed. None has demonstrated an improvement
over the shipped knife-v2. The clean experiment completed eight epochs, exported
a valid ONNX detector and failed the development comparison. It is not deployed.
No new Imou capture, private camera frame or synthetic blade was used in training.
Original VAL contains 13 positive/two negative legacy synthetic examples; TEST
contains none. These holdouts were not used to train the clean candidate.

Source audit and rejected downloads: `public-knife-data-audit-20261012.md`.
Reproduction commands: `../docs/public-knife-training.md`. Actual run artifacts
remain outside Git in the workstation's `reports/knife-public-training-20261012/`.

## Completed experiments

| Experiment | Training | Development outcome |
|---|---|---|
| Official YOLO11n, frozen first ten modules | 900 balanced public images, four epochs | Pilot VAL: 31/120 positive images found at 0.40 versus knife-v2 47/120 at 0.20; both false alarms on 2/120 negatives. Rejected. |
| Knife-v2 context/degradation diagnostic | 899 public derivatives, eight epochs | Pilot VAL: 44/120 versus baseline 47/120; both false alarms on 2/120 negatives. This run also had the subsequently corrected sliver crop and inherited fork annotation, so remains diagnostic. |
| Clean knife-v2 context/degradation | 899 public derivatives, eight epochs | Full native VAL: 330/787 positive images found at matched-false-rate threshold 0.25 versus baseline 357/787 at 0.20. Web-style recall decreased. Rejected. |

Here, a "false alarm" means a negative image with at least one knife detection;
it does not mean a false-negative image. Detection is matched to an annotated
knife at IoU 0.5. All figures above are **development VAL**, used for selection.
They are not final TEST or deployment-camera accuracy.

## Clean experiment on all 1,293 native validation images

| Model / threshold | Positive images found | Negatives with false knife | Web recall | Open Images recall | Box precision / recall |
|---|---:|---:|---:|---:|---:|
| Production knife-v2 / 0.20 | 357/787 (45.4%) | 17/506 (3.4%) | 54.5% | 59.2% | 79.5% / 38.0% |
| Clean candidate / 0.20 | 347/787 (44.1%) | 20/506 (4.0%) | 52.2% | 65.3% | 75.1% / 36.9% |
| Clean candidate / VAL-selected 0.25 | 330/787 (41.9%) | 15/506 (3.0%) | 49.7% | 65.3% | 76.9% / 35.1% |

Threshold selection is the existing lowest swept threshold >=0.20 whose negative
false-knife image rate does not exceed baseline. The candidate's better Open
Images slice does not compensate for losing more video-style knives. At the
same 0.20 threshold, both recall and false alarms are worse than the baseline.
No production threshold was lowered to make a demonstration look successful.

The original public VAL has no positive `lab` slice, so the existing full gate
correctly reports `DATA_GAP`. Separately, the available web-improvement check
is false and overall recall is worse. The candidate fails the preregistered
eligibility rule (all available VAL checks pass and overall recall improves).
The 1,162-image native TEST therefore remains unused by this experiment; there
was no test-based threshold or recipe tuning. TEST does have positive lab data;
a future qualifying candidate can receive a definite TEST gate verdict.

## Integrity, runtime and interruption recovery

- Frozen first ten modules, AdamW 0.0003, batch four, 512 px input, CPU four
  threads, Ultralytics 8.4.131 and torch 2.13.0+cpu. Starting weights are the
  trusted original knife-v2, not the preceding diagnostic fine-tune.
- Clean sampling has 450 positive / 449 negative training images after one
  derivative near-copy exclusion. Every original VAL/TEST hash/group remains
  protected. Two problematic crops fall back to full context; the inspected
  fork annotation is quarantined only from TRAIN. Thirty regenerated positive
  images were independently spot-checked by Claude across the five sources.
- Evaluation provenance includes the 899 actual transformed TRAIN records and
  4,222 base training records. All 305 missing legacy base dHashes were filled
  from SHA-verified originals (26 recovered from the publisher). Zero group,
  exact-hash or <=2-bit dHash copy leaks were found by the defined audits.
  This is audited fine-tuning provenance; it does not establish complete
  independence from every image used in generic COCO pretraining. VAL remains
  development data, and COCO TEST images use the publisher's val2017 split.
- The process stopped during epoch six on October 12. The saved checkpoint
  contained five complete epochs. On October 13, `--resume` restored its own
  optimizer/schedule, repeated the interrupted epoch and appended epochs 6-8.
  Earlier metric rows remained intact. Claude verified the continued cosine
  learning rate and closed its previous missing-dHash finding independently.
  Bitwise equivalence to an uninterrupted run is not asserted.
- Resume checkpoint SHA:
  `e83238fc61533939549d9102c1960fa199858c27dee725905248986a45ec01db`.
  Clean data manifest SHA:
  `e3623b751cefefbd60de274ab45ba03a8b6e4c37cfcfd58edfb5980cc862fd1c`.
- Candidate ONNX: 12,204,846 bytes, SHA
  `22d828881244c79d7804f8ebb5b22e451eddc4346df28db80c375638bb737be4`,
  input `[1,3,512,512]`, output `[1,5,5376]`, raw sigmoid scores, no NMS.
  Actual export/inference contract checks passed. The browser was not switched
  to this rejected candidate, so no new browser performance claim is made.
- Recorded completed-run elapsed time: 1,586.7 seconds, about 26.4 minutes.
  This excludes overnight downtime and uncheckpointed work lost in the partial
  interrupted epoch; it is not the entire end-to-end session duration.

The production knife asset remains 12,204,781 bytes, SHA
`e664c528720a3c8a85c0caff76877023dfc6185c0bec155ff2934d439ba50d81`,
threshold 0.20. A subsequent offline ensemble was evaluated once on native TEST;
see `knife-ensemble-results-20261013.md`. It is not activated in the browser.
