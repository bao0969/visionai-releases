# VisionAI Feature Matrix

Fast box-drop fall hint added 2026-11-26 (`reports/fall-eviora-20261126.md`). Action camera trial updated 2026-11-25 (fall recall, `reports/fall-transition-20261125.md`); other rows retain their recorded measurements.
Reviewed 2026-10-12 (shared COCO detector YOLO26s and hand-joint "held", `reports/coco-detector-yolo26s-20261012.md`; YOLO26n swap, `reports/coco-detector-yolo26n-20261008.md`; knife-v3 fine-tune not promoted, `reports/knife-v3-evaluation-20261007.md`; knife-v2 camera-test release; recognition audit, `reports/recognition-audit-20261003.md`). Companion to `PROJECT_STATUS.md`,
which is the source of truth.

**Reading rule:** a ✅ under *Model* means a real model file ships, its hash is verified, and the
runtime loads it. A ✅ under *UI* means only that a control exists. **A feature with UI but no
model is not a working feature**, and is marked so rather than ticked.

Legend — ✅ yes · ⚠️ partial / rule-based, not a learned model · ❌ no · 🚫 deliberately disabled

| Feature | UI | Code | Model | Tested | Real CCTV | Production |
|---|---|---|---|---|---|---|
| person | ✅ | ✅ | ✅ YOLO26s COCO cls 0, threshold0.35; containment dedup0.95 | ✅ unit + COCO val2017; measured recall/duplicate trade-off in source review | ❌ | ✅ |
| face identity and live behavior | ✅ opt-in, enrollment and deletion | ✅ browser-local profiles linked to visible person tracks | ✅ YuNet + SFace INT8, hash verified | ✅ matching, ownership and track expiration | ❌ | ❌ local trial only |
| phone | ✅ | ✅ | ✅ YOLO26s COCO cls67, threshold0.45 + five-class crop verifier; "held" from hand joints; phones/tablets add a full-width square scan of upright frames | ✅ unit; Sohas VAL37/46 phones retained, purse31→7/97 and card5→0/16 | ❌ | ⚠️ verifier merged; office-camera recall unmeasured |
| knife | ✅ | ✅ | ✅ clean-init distilled v4 YOLO11s512, threshold0.35 | ✅ TEST419/461=90.89%; video180/188=95.74%; false22/970=2.27%; browser alert | ❌ | ⚠️ owner-directed interim main release; research NOT_QUALIFIED because false-image cap2% failed; real-camera accuracy unmeasured; `reports/knife-v4/README.md`; iPhone/iPad: in the page's runtime on CPU, 1 crop/1.5 s, trial, unverified on a device |
| sitting | ✅ | ✅ | ⚠️ pose joints first, person box otherwise | ✅ unit + POLAR (eye-level) | ❌ | ✅ |
| standing | ✅ | ✅ | ⚠️ pose joints first, person box otherwise | ✅ unit + POLAR (eye-level) | ❌ | ✅ |
| pose posture | ✅ diagnostics line | ✅ fused into posture | ✅ MediaPipe Full, hash verified | ✅ unit + POLAR + browser run | ❌ | ✅ on by default, `NEXT_PUBLIC_VISIONAI_POSE_POSTURE=off` disables |
| R3D fall model (offline) | ❌ | ❌ | ⚠️ trained, **not loaded** | ✅ offline test only | ❌ | ❌; separate from the pose-based camera trial below |
| knife ensemble (local images) | ❌ CLI only | ✅ offline evaluator/image runner | ⚠️ existing knife-v2 + COCO class 43 | ✅ public TEST images found 41.6% -> 43.2%; negatives with false knife 5.3% -> 5.5% | ❌ | 🚫 offline research; legacy gate NOT_BETTER |
| knife sliced review (local images) | ❌ CLI only | ✅ crop evaluator + new-holdout builder + image runner | ⚠️ existing weights, no new training | ✅ fresh COCO TEST 4 -> 63/117 positives; negative alarms 23 -> 42/400 | ❌ | 🚫 NOT_QUALIFIED; explicit --research, no alerts |
| knife M512+S640 experiment | ⚠️ local browser tool | ✅ private AMD WebGPU worker | ⚠️ two verified candidates, explicit opt-in | VAL497/610=81.48%; locked TEST585/955=61.26%, negative13/187; integrated live-COCO alert observed | ❌ | 🚫 TEST failed goal; development only; shipped dashboard unchanged; see `docs/knife-ensemble-experiment.md` |
| knife private WebGPU experiment | ⚠️ local browser tool | ✅ private AMD one-model worker | ✅ same v4 bytes as default WASM, explicit backend opt-in | live-COCO alert4.933s;16 accepted scans P95 239ms, one cold scan1683ms rejected | ❌ | ⚠️ WebGPU path remains experiment; main uses WASM; `reports/knife-v4/README.md` |
| action candidate (ST-GCN++) | ❌ | ✅ offline video/pose CLI | ⚠️ official checkpoint in local cache | ✅ unit + real upstream demo smoke | ❌ | 🚫 research only |
| known-person recognition (face + continuity + body re-ID) | ✅ enrolment panel with consent, 10 s enrolment video, multi-photo upload, names on boxes, "Đang thấy" status | ✅ face worker, re-ID worker, identity tracker, `/api/known-people` (face + 24 h body samples), alert text, crowd count excludes recognised people | ✅ YuNet 2023mar + AdaFace IR-101 WebFace12M (WebGPU) + OSNet-AIN x1.0 MSMT17, ByteTrack-style tracker, hash verified | ✅ AdaFace LFW 99.77%, 28 px faces 96.4% at FAR 1e-4 (SFace 60.5%); tracker MOT17 ID switches −23-46%; body GMDCSA 96.7% of names right at 0.80, 22.4 right / 0.8 wrong per draw (colour 85%, 11.6 / 2.0); packaged desktop crowd run; `reports/person-reid-20261130.md` | ❌ | ⚠️ on when someone is enrolled; body names valid for today's clothes; colour-only guess only without the re-ID model; owner-camera accuracy unmeasured |
| pose action camera trial (fall/running + normal) | ✅ labels on video + panel, per-run switch, pose/scoring diagnostics | ✅ train CLI + browser port, motion/temporal confirmation incl. rapid torso-rotation/hip-drop transition; portrait/wide ROI and CPU cadence repairs | ⚠️ MediaPipe skeleton classifier including CAUCAFall and Running Posture Analysis, lie-down windows weighted 5x, hash verified | ✅ runtime replay: fall 13/23 caught, false 2/81 (prior 9/23, 2/81; test reused); running 6/7, false 0/97; `reports/fall-transition-20261125.md` | ❌ | ⚠️ owner-requested trial ON by default; screen-only, no automatic alerts; substantial missed falls, no owner-camera accuracy measured; `docs/action-camera-trial.md` |
| fast box-drop fall hint ("cần kiểm tra") | ⚠️ one line in the action trial panel | ✅ `lib/ai/fast-drop-check.ts` on the tracked person boxes: fast top drop with widening box, confirmed, then stays low 2 s; holds off below ~4.5 samples/s and clears on camera gaps | ⚠️ rule on the shipped COCO person boxes, no new model; stay-low time locked on development clips | ✅ parity with the Python reference (31 public clips); EVIORA-HAR real falls behind a chair 30-31/45 within 3 s at 5-10 Hz, full view 8-10/45, 0/60 walk and lying down on purpose, 2/30 stand-to-sit; public validation non-falls 11/312 incl. 3/4 kneels, 2/4 pick-ups; `reports/fall-eviora-20261126.md`; clean test: UB-SuitFall 42/60 falls (31 within 3 s), 2/48 non-falls; Le2i 69/130 (26 within 3 s), 3/60; URFall 7/40 non-falls (crouching); non-falls 12/385 overall; `reports/fall-fastdrop-clean-20261126.md`; HAR Politehnica squat/bend/sit/stagger 0/319 (`reports/fall-squat-20261126.md`) | ❌ | ⚠️ display only: never an event, alert, call or BehaviorKind; not measured on the owner's camera |
| running | ⚠️ trial panel only | ✅ own-track cyclic leg motion + classifier | ⚠️ public treadmill training, limited transfer evidence | ✅ trial runtime replay; see row above | ❌ | ⚠️ trial only, not an alert BehaviorKind |
| punching | ⚠️ shows reason | ✅ fail-closed | 🚫 none | ✅ unit | ❌ | 🚫 |
| fighting | ⚠️ shows reason | ✅ fail-closed | 🚫 none | ✅ unit | ❌ | 🚫 |
| slapping | ⚠️ shows reason | ✅ fail-closed | 🚫 none | ✅ unit | ❌ | 🚫 |
| holding_weapon | ⚠️ shows reason | ✅ fail-closed | 🚫 none | ✅ unit | ❌ | 🚫 |
| intrusion | ✅ | ✅ | ⚠️ ROI rule over person | ✅ unit | ❌ | ✅ |
| crowd | ✅ | ✅ | ⚠️ person count rule | ✅ unit | ❌ | ✅ |
| camera_quality | ✅ | ✅ | ⚠️ frame-quality heuristic | ✅ unit | ❌ | ✅ |
| ROI | ✅ | ✅ | n/a geometry | ✅ unit | ❌ | ✅ |
| video search | 🚫 hidden | ✅ dormant | n/a query parser | ✅ unit | ❌ | 🚫 stability mode |
| alerts | ✅ | ✅ | n/a | ✅ unit + route | ❌ | ✅ |
| Telegram | ✅ | ✅ | n/a | ✅ unit | ❌ | ✅ |
| Messenger (Page Vision) | ✅ pairing panel, 24 h window, test message | ✅ Graph Send API, signed webhook pairing, per-channel idempotency | n/a | ✅ unit + route (signature, pairing, window) | ❌ | ⚠️ needs Page token, App Secret, verify token and webhook in Meta; untested live |
| Zalo Bot notifications | ✅ Desktop pairing menu | ✅ camera alerts and Wi-Fi monitor text | n/a | ✅ mocked pairing and delivery | ❌ | ❌ requires a paired bot |
| Messenger notifications | ✅ Desktop test and activation menu | ✅ private photos for fall, knife-holder and sitting-phone in Desktop, plus text for other routed alerts | ⚠️ fall trial | ✅ live sample photo and mocked event routing | ❌ | ❌ requires configured Page and recipient |
| Phone calls for camera alerts | Desktop configuration | ✅ first fall or knife alert queues one Twilio call | ⚠️ fall trial | ✅ mocked voice API | ❌ | ❌ requires Twilio Voice and an operator number |
| voice / desktop Voice PTZ | 🚫 hidden by default | ✅ microphone/VAD/STT/agent/IPC | ⚠️ external STT; TTS unavailable | ✅ unit + route + build; physical test pending | ❌ | 🚫 stability mode |
| PTZ | ✅ | ✅ | n/a ONVIF | ✅ unit + safety | ❌ | ⚠️ desktop only |
| RTSP | ✅ | ✅ | n/a FFmpeg | ✅ unit | ❌ | ⚠️ desktop only |
| VisionAI Mobile view/voice PTZ | ✅ native app | ✅ opt-in Electron HTTPS/HLS gateway + native STT | n/a | ✅ parser/guard/typecheck; iOS/Android JS export; EAS profiles, no build yet; device test pending | ❌ | 🚫 gateway off by default |
| Imou | ✅ | ✅ | n/a vendor API | ✅ unit | ❌ | ✅ |
| runtime telemetry | ✅ diagnostics | ✅ bounded ingest | n/a | ✅ unit + E2E | ❌ | ✅ |
| Wi-Fi Sensing | ✅ + server monitor/arm panel | ✅ engine also runs server-side on every board post; events + armed alerts (history + Telegram) | ⚠️ CSI jitter heuristic; learned models (logistic/CNN/TCN/Transformer) benchmarked on public CSI 2026-10-19, none beat it, none shipped | ✅ unit + labeled replays (hand wave 16/16, office walks 19/19 live, 17/19 at 10 s posts) + live board + public recordings (motion 30/30, still person 28/30, empty rooms 3/18 false; armed alerts BUET 23/24, espectre 9/15, 3 false in 1.95 h) + local HTTP E2E + live production board (adopted 2026-10-19, server calibrated, MOTION/PRESENCE transitions in an occupied office; no ground truth yet) | ❌ | ⚠️ enabled; monitoring on by default (max 2 boards), arming opt-in; motion near the board/desk path; still person not detected |
| Active Learning review queue | 🚫 hidden | ✅ dormant | 🚫 no candidate loaded | ✅ unit + route | ❌ | 🚫 stability mode |
| Model Lab | 🚫 hidden | ✅ dormant | 🚫 no candidate loaded | ✅ unit + route | ❌ | 🚫 stability mode |

## What the ⚠️ marks actually mean

**Wi-Fi recognition, 2026-10-19:** server empty-room calibration now pins an
operator-declared reference and temporarily requests complete 4-second batches.
The dashboard records operator-labelled local trials; stationary presence is
scored only beyond the two-minute hold, using report time and missing-data coverage.
These changes do not qualify stationary-person accuracy at the owner's site.
The gain-normalized candidate was rejected for increased empty-room false presence.
See `docs/wifi-recognition-validation.md`. Claude reviewed it on 2026-10-19 (two fixes, 9277557).
A learned-model benchmark on public CSI found no model better than the heuristic and showed the
public empty-vs-static data is confounded with recording time; see `reports/wifi-har-benchmark-20261019/`.

**Posture (sitting/standing)** is not a trained posture classifier. Where the MediaPipe pose
worker has a fresh verdict for a tracked person (hips, knees and thigh angle visible), that
verdict is the claim; otherwise it is inferred from the geometry of the COCO person box
(`inferCoarsePosture`). Both are smoothed by `lib/ai/posture-stabilizer.ts`, and the rule is
`lib/ai/posture-fusion.ts`. It reports `unknown` rather than guessing when neither source can
tell — `postureOf()` preserves that third state precisely so an alert cannot treat "could not
tell" as "sitting".

Measured on POLAR test (eye-level stock photos, not CCTV): standing read as sitting 20.9% → 9.0%,
sitting found 64.6% → 77.9% (YOLOv8n person boxes; with YOLO26n since 2026-10-08: 74.5% found, standing read as sitting 8.0%). A high-mounted camera is unmeasured; the diagnostics line counts
box-sitting/pose-standing disagreements so it can be watched on the real camera.

**Knife** now uses knife-v2, deployed at the owner's request before physical-camera validation.
The 2026-10-13 public-data training attempts are not promoted. A local-image
ensemble preserves knife-v2 and adds COCO knife evidence: 287 -> 298/690 held-out
positive images found, negative images with false knife 25 -> 26/472. This is a
small gain, with unchanged lab recall and many knives still missed. It remains
offline; no live alert/dashboard switch. Commands: `docs/offline-knife-ensemble.md`;
results: `reports/knife-ensemble-results-20261013.md`.
On public held-out data at the validation-chosen threshold 0.20, it finds 34.2% of knife
images (lab 98.7%, web 26.2%) and raises a false knife on 2.1% of negatives. The lab is one
room, not a general CCTV result. See `reports/knife-v2-evaluation-20261004.md`; the deployment
camera still needs testing. Confirmation and person association remain necessary for an alert.
On 2026-10-05 it missed both knife holds witnessed on the office camera: the knife was large and
plainly visible, and knife-v2 scored it 0.01-0.05 (COCO's knife class 0.007-0.012). Since then the
worker also scans person crops (helps small, distant knives; lab frames pulled back 3x went from
25/57 to 52/57) and the dashboard names the gate each scan stopped at, with its best score.
Neither fixes a model that does not recognise this knife; that needs labelled camera frames.

**Intrusion, crowd and camera_quality** are rules over person detections — a region test, a count
threshold, and a frame-quality heuristic. They are honest, useful, and not machine learning. Do not
describe them as behaviour recognition. The complete set of behaviours the decision engine can emit
is `BehaviorKind` in `lib/ai/decision-engine.ts`: `camera_quality`, `knife_holder`, `intrusion`,
`sitting_phone`, `crowd`. Anything not in that union cannot produce an alert, whatever the UI
suggests.

**`running`** is not an alert behaviour. The fall/running trial now has a trained
gait classifier and cyclic-leg-motion confirmation. Most other uses of the word
in code still refer to the detection loop's lifecycle state.

**R3D fall** weights still have no runtime path. The separate **pose action camera trial**
now scores falling and running in the visible panel. Desktop can route confirmed fall episodes as alerts. Running remains display-only.

**RTSP and PTZ** run in the Electron desktop app, which spawns FFmpeg locally. They are not
available in the hosted web deployment, which is why Production reads ⚠️ rather than ✅.

**Stability mode** keeps Active Learning, Model Lab, Video Search and Voice/PTZ out of the
production dashboard by default (Wi-Fi Sensing was re-enabled on 2026-10-01; it needs an ESP32-C6
on the operator's USB port and reports hand-scale motion, not room presence). Their authenticated code and stored data remain available,
but they do not mount or make background requests. Each can be re-enabled independently after a
camera soak; see `docs/operations/stability-mode.md`.

## The Real CCTV column is entirely ❌

That is the honest state, and it is the point of the column. The knife model's published numbers
come from 162 Open Images stock photographs; the fall model's come from an academic-style split.
Neither is a camera. Until `datasets/golden-cctv/` holds real footage, no row in this table can
move to ✅ in that column, and no accuracy figure in this repository should be quoted as camera
accuracy.
