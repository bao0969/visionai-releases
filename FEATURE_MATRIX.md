# VisionAI Feature Matrix

Verified 2026-09-21 against runtime `origin/main` @ `f05b226`. Companion to `PROJECT_STATUS.md`,
which is the source of truth.

**Reading rule:** a ✅ under *Model* means a real model file ships, its hash is verified, and the
runtime loads it. A ✅ under *UI* means only that a control exists. **A feature with UI but no
model is not a working feature**, and is marked so rather than ticked.

Legend — ✅ yes · ⚠️ partial / rule-based, not a learned model · ❌ no · 🚫 deliberately disabled

| Feature | UI | Code | Model | Tested | Real CCTV | Production |
|---|---|---|---|---|---|---|
| person | ✅ | ✅ | ✅ COCO cls 0 | ✅ unit | ❌ | ✅ |
| phone | ✅ | ✅ | ✅ COCO cls 67 | ✅ unit | ❌ | ✅ |
| knife | ✅ | ✅ | ✅ knife-v1 | ✅ unit + stock benchmark | ❌ | ✅ |
| sitting | ✅ | ✅ | ⚠️ derived from person box | ✅ unit | ❌ | ✅ |
| standing | ✅ | ✅ | ⚠️ derived from person box | ✅ unit | ❌ | ✅ |
| fall | ❌ | ❌ | ⚠️ trained, **not loaded** | ✅ offline test only | ❌ | ❌ |
| running | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| punching | ⚠️ shows reason | ✅ fail-closed | 🚫 none | ✅ unit | ❌ | 🚫 |
| fighting | ⚠️ shows reason | ✅ fail-closed | 🚫 none | ✅ unit | ❌ | 🚫 |
| slapping | ⚠️ shows reason | ✅ fail-closed | 🚫 none | ✅ unit | ❌ | 🚫 |
| holding_weapon | ⚠️ shows reason | ✅ fail-closed | 🚫 none | ✅ unit | ❌ | 🚫 |
| intrusion | ✅ | ✅ | ⚠️ ROI rule over person | ✅ unit | ❌ | ✅ |
| crowd | ✅ | ✅ | ⚠️ person count rule | ✅ unit | ❌ | ✅ |
| camera_quality | ✅ | ✅ | ⚠️ frame-quality heuristic | ✅ unit | ❌ | ✅ |
| ROI | ✅ | ✅ | n/a geometry | ✅ unit | ❌ | ✅ |
| video search | ✅ | ✅ | n/a query parser | ✅ unit | ❌ | ✅ |
| alerts | ✅ | ✅ | n/a | ✅ unit + route | ❌ | ✅ |
| Telegram | ✅ | ✅ | n/a | ✅ unit | ❌ | ✅ |
| voice | ✅ | ✅ | ⚠️ external STT/TTS | ✅ unit | ❌ | ✅ |
| PTZ | ✅ | ✅ | n/a ONVIF | ✅ unit + safety | ❌ | ⚠️ desktop only |
| RTSP | ✅ | ✅ | n/a FFmpeg | ✅ unit | ❌ | ⚠️ desktop only |
| Imou | ✅ | ✅ | n/a vendor API | ✅ unit | ❌ | ✅ |
| runtime telemetry | ✅ diagnostics | ✅ bounded ingest | n/a | ✅ unit + E2E | ❌ | ✅ |
| Active Learning review queue | ✅ experimental | ✅ collection/review | 🚫 no candidate loaded | ✅ unit + route | ❌ | ⚠️ tooling only |

## What the ⚠️ marks actually mean

**Posture (sitting/standing)** is not a trained posture classifier. It is inferred from the
geometry of the COCO person box (`inferCoarsePosture`), then smoothed by
`lib/ai/posture-stabilizer.ts`. It reports `unknown` rather than guessing when the box shape is
ambiguous — `postureOf()` preserves that third state precisely so an alert cannot treat "could not
tell" as "sitting".

**Intrusion, crowd and camera_quality** are rules over person detections — a region test, a count
threshold, and a frame-quality heuristic. They are honest, useful, and not machine learning. Do not
describe them as behaviour recognition. The complete set of behaviours the decision engine can emit
is `BehaviorKind` in `lib/ai/decision-engine.ts`: `camera_quality`, `knife_holder`, `intrusion`,
`sitting_phone`, `crowd`. Anything not in that union cannot produce an alert, whatever the UI
suggests.

**`running`** is not a behaviour. The word appears throughout the code meaning "the detection loop
is running"; there is no gait or speed model anywhere in the repository.

**Fall** has trained weights and an offline test result, and is wired to nothing. The `fall` row is
❌ under both UI and Code on purpose: there is no code path, so there is nothing to shadow.

**RTSP and PTZ** run in the Electron desktop app, which spawns FFmpeg locally. They are not
available in the hosted web deployment, which is why Production reads ⚠️ rather than ✅.

**Active Learning** ships only as operator tooling: it selects bounded candidate samples after
ordinary inference, accepts explicit human review, and can prepare versioned datasets. It does not
train automatically, load a candidate model, change an alert, or promote anything. Its production
mark is therefore ⚠️, not ✅ for an AI capability.

## The Real CCTV column is entirely ❌

That is the honest state, and it is the point of the column. The knife model's published numbers
come from 162 Open Images stock photographs; the fall model's come from an academic-style split.
Neither is a camera. Until `datasets/golden-cctv/` holds real footage, no row in this table can
move to ✅ in that column, and no accuracy figure in this repository should be quoted as camera
accuracy.
