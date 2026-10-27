# Real/security-camera data sources for VisionAI

## Decision

VisionAI should prefer real surveillance/security-perspective data over generic stock photos, but it must keep three things separate:

1. **Official/source labels** — preserve them as supplied by the dataset.
2. **LocateAnything teacher proposals** — useful for missing boxes, label QA and unlabeled media, but never ground truth by themselves.
3. **Golden/final-test labels** — independently reviewed and locked away from teacher/training outputs.

The local deployment target remains **Windows + GTX 1650**. LocateAnything-3B is not part of realtime inference and is not expected to run on that machine. The training helper refuses that unsupported heavy-model path by default.

## Vetted sources

| Source | Why it helps VisionAI | License / policy | Default |
| --- | --- | --- | --- |
| `KvCgRv/FPI-Det` | 22,879 surveillance-perspective phone-use images; phone/head annotations | MIT per dataset README | Recommended |
| `visym/cap` | Consented security-like elevated-view activity video, including cell-phone use | CC BY 4.0 | Recommended, subset only |
| `stresearch/otw` | Security-video viewpoint; talking/texting on phone plus person tracks | CC BY 4.0 | Recommended, subset/local import |
| `AlexanderMelde/SPHAR-Dataset` | Real surveillance actions: hitting, sitting, walking, running, neutral | Mixed: downloader accepts only UT-Interaction (MIT), MEVA (CC BY 4.0), VIRAT Ground (research & commercial) filename prefixes | Recommended filtered subset |
| `ari-dasci/OD-WeaponDetection` | Knife/pistol/handled-object data for weapon hard negatives | CC BY-SA 4.0 | Optional; review ShareAlike obligations |
| `Deepknowledge-US/US-Real-time-gun-detection-in-CCTV-An-open-problem-dataset` | Real CCTV weapon research data | Non-commercial / research-only | Blocked by default |

Action/fall/fighting sources added on 2026-10-27 (MEVA, CAUCAFall, GMDCSA-24, fight and
violence sets, PYSKL skeletons) are listed with their licence gates in
`docs/action-dataset-sources.md`.

Do **not** silently mix research-only/non-commercial media into a production-training corpus. In particular, SPHAR is an aggregator with per-source licenses. The default fetcher rejects UCF-Crime, BIT-Interaction, UCF-ARG, Okutama, Live Videos, CASIA, CAVIAR and any unknown filename prefix.

## Commands

List the curated registry:

```bash
python training/prepare_external_cctv.py list
```

Fetch a small real SPHAR subset directly from GitHub. This stores binaries under the already-ignored `datasets/external` tree:

```bash
python training/prepare_external_cctv.py fetch-sphar \
  --classes hitting sitting walking running neutral \
  --limit-per-class 25
```

Turn downloaded media into a teacher candidate manifest:

```bash
python training/prepare_external_cctv.py candidates \
  --source sphar-permissive \
  --input-root datasets/external/real-cctv/sphar-permissive \
  --out datasets/teacher-proposals/sphar-candidates.jsonl \
  --sample-interval-sec 1.0 \
  --max-samples-per-video 12
```

On a **supported external Linux GPU host**, run the existing teacher:

```bash
python training/locateanything_teacher.py \
  --candidates datasets/teacher-proposals/sphar-candidates.jsonl \
  --out datasets/teacher-proposals/sphar-locateanything.jsonl \
  --preset visionai \
  --device cuda \
  --dtype bfloat16 \
  --resume
```

For fighting/punching data, add task-specific grounding queries instead of pretending the image-grounding model is a temporal action classifier. Example development query:

```bash
python training/locateanything_teacher.py \
  --candidates datasets/teacher-proposals/sphar-candidates.jsonl \
  --out datasets/teacher-proposals/sphar-person-proposals.jsonl \
  --query person="person" \
  --device cuda \
  --resume
```

Use the source clip class/temporal label for the action and use LocateAnything primarily to localize people/objects. A still-image teacher cannot establish a temporal action such as fighting from one frame with benchmark-grade reliability.

## Promotion rule

Nothing is "thrown into production" immediately. The promotion path is:

```text
real dataset -> license filter -> official label import / teacher proposals
             -> human review -> development/train split
             -> train small GTX1650-suitable model
             -> untouched independent benchmark
             -> ONNX export -> realtime VisionAI
```

If an external source has official labels, those labels win over teacher proposals. Teacher output can flag disagreements for review, not rewrite the official label automatically.
