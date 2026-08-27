# VisionAI dataset foundation

This directory is intentionally empty of real media and metrics. The example is a metadata template, **not a real labeled sample**.

## Layout

- `raw/`: immutable imported images/frames (not supplied).
- `reviewed/`: reviewed source metadata/media staging (not supplied).
- `prepared/{train,val,test}/`: generated leakage-safe splits (not supplied).
- `metadata.schema.json`: portable JSON Schema contract.
- `metadata.example.json`: illustrative template only.
- `training/prepare_dataset.py`: stdlib validation, dedupe, grouping, and materialization.

Empty directories contain `.gitkeep` only. Do not place private camera footage in Git.

## Metadata rules

Only samples with `review.status = approved`, a reviewer, and review timestamp are accepted. Bounding boxes use normalized `[x1,y1,x2,y2]`. Every sample must carry session, source-video, and time-window IDs so a complete group can be assigned to exactly one split.

The script validates the operational subset of `metadata.schema.json` without dependencies. CI or editors may additionally validate the JSON Schema using any Draft 2020-12 validator.

## Prepare a split

```bash
python training/prepare_dataset.py \
  --metadata C:/secure/visionai/metadata.json \
  --source-root C:/secure/visionai \
  --output datasets/prepared \
  --group-by session \
  --mode copy
```

`--group-by` accepts `session`, `video`, or `time-window`. Group assignment is deterministic for a given `--seed`; it never splits one group across train/val/test. `--mode link` creates hard links where supported and safely falls back to copying.

Exact SHA-256 dedupe is always enabled. If Pillow is installed, an optional 8x8 grayscale average hash also catches visually near-identical images (`--perceptual-distance`, default 4 bits). Files Pillow cannot decode still receive exact dedupe.

Outputs include per-split metadata and `split_manifest.json` with assignments, counts, and duplicate provenance. Generated outputs should be rebuilt rather than hand-edited.

## Tests

```bash
python -m unittest tests.test_prepare_dataset -v
```

No accuracy metric should be reported until independent, real, reviewed test media and ground truth exist.
