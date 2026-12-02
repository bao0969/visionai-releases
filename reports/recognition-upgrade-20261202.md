# Recognition upgrade: ByteTrack-style tracker and AdaFace (2026-12-02)

Owner asked for recognition "like the big projects", that does not mix people
up. No system has zero errors; large systems hold wrong identifications to a
very small rate and abstain ("chưa nhận ra") when unsure. This change moves the
two weakest links to what those systems use, and measures each against the
previous version on public benchmarks. It does not yet measure the owner's own
cameras (pending owner video).

## 1. Person tracker (`lib/ai/byte-tracker.ts`)

Name swaps start in the tracker: when two boxes swap ids, the name goes with
the box. The previous tracker (kept as `updateGreedyPersonTracker`) matched
boxes greedily by overlap with the previous frame and had no motion model.

The new one, same contract (index-aligned ids, detection boxes):
- per-box constant-velocity Kalman filter (centre x/y, width, height), ByteTrack
  noise weights scaled to the real time between frames;
- association against the predicted boxes, optimal (Hungarian) assignment;
- ByteTrack's two stages: boxes scoring ≥0.5 first, weaker boxes only to tracks
  seen a frame ago; then any remaining box to remaining tracks;
- a lost track coasts on its velocity for 1 s, then stands still; kept 2 s.

MOT17 train (7 sequences, ground-truth ids, public detections), evaluated on
the frames the tracker saw. Parameters were chosen on FRCNN detections at
every 3rd frame (54-configuration sweep, `mot17/sweep-frcnn-stride3.json`),
then checked on SDP detections, which were not used for the choice:

| detections | frames | ID switches old → new | IDF1 old → new | MOTA old → new |
| --- | --- | --- | --- | --- |
| FRCNN | all | 1,721 → 1,132 (−34%) | 0.515 → 0.533 | 0.453 → 0.459 |
| FRCNN | every 3rd | 1,874 → 1,056 (−44%) | 0.491 → 0.528 | 0.419 → 0.440 |
| FRCNN | every 10th | 1,320 → 1,053 (−20%) | 0.437 → 0.463 | 0.353 → 0.377 |
| **SDP** | all | 2,690 → 1,466 (−46%) | 0.574 → 0.596 | 0.599 → 0.610 |
| **SDP** | every 3rd | 2,365 → 1,444 (−39%) | 0.546 → 0.581 | 0.559 → 0.584 |
| **SDP** | every 10th | 1,737 → 1,345 (−23%) | 0.487 → 0.527 | 0.467 → 0.502 |

Long-term re-identification (someone leaving and coming back) stays in the
identity layer, which matches bodies against the day's gallery anywhere in
the frame.

## 2. Face recognition: AdaFace IR-101

SFace (MobileFaceNet, 128-d) is replaced by AdaFace IR-101 trained on
WebFace12M (`minchul/cvlface_adaface_ir101_webface12m`, CVLFace, MIT code;
WebFace12M is a non-commercial research set — the owner accepted this on
2026-12-02). AdaFace was designed for low-quality faces, which is what a
CCTV face is. Exported from the published safetensors (no pickle): ONNX vs
PyTorch max difference 1e-5; packed with float16 weights in seven files of
≤24.5 MiB (GitHub refuses files over 100 MB), computed in float32: cosine
0.999998 to the float32 export. Runs on WebGPU in the face worker, multi-thread
WASM otherwise. `tests/fixtures/adaface-parity.json` checks the app's own
alignment + the shipped parts against the float32 reference (cosine > 0.995).

LFW, all 13,233 images detected and aligned like the app (YuNet + the 112
template), probes also shrunk to 40 / 28 px and JPEG q60 (`face-bench.json`):

| measure | SFace | AdaFace |
| --- | ---: | ---: |
| LFW 6,000 pairs, 10-fold | 99.42% | **99.77%** |
| 1:1 TAR at 1 false accept in 10,000, clean | 99.43% | **99.95%** |
| same, 40 px probe | 93.48% | **99.85%** |
| same, 28 px probe | 60.51% | **96.41%** |
| 1:1 TAR at 1 in 100,000, 28 px probe | 38.97% | **88.26%** |
| open set (423 enrolled ×3 images, 2,045 stranger images): correct names with wrong names ≤0.1%, clean | 99.13% | **99.92%** |
| same, 28 px probes | 44.97% | **88.53%** |
| open set, no wrong name at all, clean | 14.1% | **55.6%** |

Shipped thresholds (single frame; two agreeing frames are still required):
name at ≥0.34 (different people: 1 in 10,000 pairs reaches 0.26); stranger
below 0.15; faces with AdaFace norm < 15 are ignored, enrolment needs ≥17
(`quality.json`: clean LFW norms are 19.5-24.5 p10-p90).

### Multi-frame template

Each track keeps its last 6 usable faces and matches their quality-weighted
mean (the AdaFace norm is the weight), as video face systems do. A face that
confidently names someone else restarts the template. An unclear face on an
unnamed track no longer wipes it.

### Re-enrolment

Stored SFace samples cannot be compared with AdaFace ones. They are kept (with
a `model` column added by migration) only to flag "cần quét lại" in the panel;
the next scan of that person replaces them.

## 3. Desktop run (packaged app)

Same harness as 2026-11-30 (`reports/person-reid-20261130.md`): packaged build,
fake camera on a GMDCSA-24 mosaic video, enrol with "Quay đăng ký 10 giây",
read the panel every 2.5 s (`desktop-e2e-run5.json`):

| run | named | under review | named by face / body | crowd alerts |
| --- | ---: | ---: | --- | --- |
| 4 (2026-11-30, SFace, old tracker) | 60/67 | 0 | 20 / 21 (+19 carried) | 2, both "ngoài ra 1 người quen" |
| **5 (AdaFace, new tracker)** | **77/79** | 0 | **71 / 6** | 2, both "ngoài ra 1 người quen" |

Every crowd screenshot shows the name on the right person; the face path now
names him in the 2×2 and 3×2 mosaics (faces of 20-30 px), and marks another
person "Người lạ". Installer 379 MB (+113 MB for AdaFace).

## Still open

- Owner camera video (2-5 min, enrolled people mixed with others, consent) to
  measure wrong-name rate on the real scene and tune thresholds there.
- First load downloads/verifies ~130 MB of face weights (desktop: local).
