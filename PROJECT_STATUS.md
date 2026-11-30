# VisionAI Project Status

## Fall model v2 trial, display only (2026-11-30)

The action trial panel now has an option "Model ngã v2 (thử nghiệm, chỉ hiển
thị)", off by default, which can only be changed before the camera starts.
When it is on, the trial loads `public/models/action-shadow/fall-v2.json`
instead of the v1 model. v2 is a fall-only HGB model with 248 features: the v1
features plus an 18-feature fall block. While it runs, nothing sends a fall
alert or places a call, and running is not scored.

The runtime keeps scoring a person for up to 1.2 s after their pose is lost, so
a confirmation survives a single missing pose. It also drops the hand-written
fall motion gate for v2 only. v1 behaviour is unchanged.

On the HARE validation split, measured with this same browser runtime:

| Result | v2 | Best v1 |
| --- | --- | --- |
| Falls caught within 3 s (of 44 with a known start time) | 32 (72.7%) | 26 |
| Non-fall clips with a false alarm (of 320) | 4 | 6 |
| Delay for falls caught in time, p50 / p95 | 1.57 s / 2.73 s | — |

v2 does not meet the target of 90% of falls within 3 s. It has not been run on
the independent test split or on the owner's own cameras. Python/TypeScript
parity is checked by `tests/fixtures/action-features-v2-parity.json`. Evidence
is in `reports/claude-evidence-20261130/` on branch `claude/bold-cannon-mnbgt2`.
## Training-data provenance audit (2026-11-28)

The owner asked how to prove which image, label and video data trained the AI
now that the DP-IT workstation has been wiped. Report:
`reports/training-data-provenance-20261128.md`, with evidence and the
`training/provenance_audit.py` tool (`inventory`, `rehash`).
- All 6 served model files match their declared SHA-256. The knife and phone
  verifier ONNX files embed their training paths, which are on the "Uncle Bao"
  machine (`E:\du-an-work`), not on DP-IT. DP-IT only ran experiments that were
  never shipped: knife-v3, public-knife 10/2026 and Wi-Fi HAR.
- GMDCSA-24 was re-fetched at publisher commit `d3edb5d`: 170/170 files match
  the VPS per-file hash list of 2026-09-15. All 160 videos are in the R3D
  split, and the R3D v2 weights are still in GitHub LFS.
- The Ultralytics initial checkpoints match the hashes in the training plans
  (2/2).
- Several sources were evaluation-only, rejected or unused. Do not claim that
  "all data was used for training". The report's table 2 is the record.
- Evidence deck for the owner (23 slides, Vietnamese):
  `reports/training-data-provenance-20261128/VisionAI-bang-chung-du-lieu.pptx`.
  It covers the data sources, labelled samples, trained models, features and
  the evidence chain. At the owner's request, the commit-by-author chart and the
  AI-code line were removed. The deck was then rewritten in plain language (25
  slides) with, for each source, its author, verification link (URL or DOI),
  what the project did with it, its storage machine and path (still there,
  needs checking, or erased with DP-IT) and its check result. Public
  videos and labels remain credited to their authors, as their licences
  require. Later the owner had the "public videos and labels" line removed from
  the scope slide. Added: breakthrough points (based on how the project is
  built, with no head-to-head product comparison), data needed per model
  (Ultralytics: >=1,500 images and >=10,000 labelled instances per class) versus
  what each model used, and accuracy metrics per model. The owner then had the
  "not measured on the real camera" notes removed. Added: a full data inventory
  (1,281 videos; 69,234+ raw images; label counts) and all 21 training runs
  with data splits and epochs ("không ghi" where the repo has no epoch count).
  The deck is now 36 slides. The "breakthrough" slide was renamed "Điểm nổi
  bật". In-browser inference is a strength, not a novelty, and alert images
  still leave the device, so its card was reworded. The OD-WeaponDetection cell
  now splits its 63,129 files into 46,241 images and 16,882 label files.
  Later the deck grew to 39 slides: what each file type contains, and frames cut from
  videos. For the frame counts, CAUCAFall and Running Posture were re-downloaded
  (193/193 publisher SHA-256 match), plus GMDCSA-24 and SPHAR. The project's
  split code was re-run (val/test counts match the replay), and frames were
  counted with ffprobe: train 226,455 frames, about 24,798 skeleton samples at
  3 Hz. Evidence: `reports/training-data-provenance-20261128/frame-counts.json`.
  For KTH, www.csc.kth.se was added to the du-an environment allowlist and
  the 6 zips were re-downloaded. Their byte sizes match DATASET_STATUS.json
  (6/6). The 599 videos have 289,716 frames, split train/val/test
  194,672 / 47,092 / 47,952 (408/95/96 clips, 17/4/4 people). AVA v2.2 was
  re-downloaded from the S3 annotations zip; its byte size matches. It has
  1,105,692 label rows on 299 films and 234,630 keyframes. The project's label
  map selects 422,807 rows (train 330,650, val 92,157), and each per-label count
  matches DATASET_STATUS.json. The AVA videos were never downloaded.
  SPHAR re-fetched from GitHub: 235/235 videos match the VPS list. For CAP,
  dl.dropboxusercontent.com was added to the allowlist; the archive matches the
  VPS SHA-256 and the publisher MD5, and 145/145 files match (94 videos, 77,817
  frames). The next step left from the audit is to retrieve data from the Uncle
  Bao machine (knife v4 manifest aaf8d3c7…), the VPS and Kaggle. Correction: 91 hand-labelled Imou office frames
  (12/10) did train knife-cam v1/v2 (not shipped). The earlier "Imou never
  trained" line was wrong and is fixed in the report and the deck. Generator:
  `deck/build.js` (pptxgenjs).
- OD-WeaponDetection and FPI-Det were re-fetched from their Google Drive links:
  63,129/63,129 and 45,759/45,759 files match. Three OD files with non-ASCII
  names were renamed by unzip and matched by hash. The GMDCSA v2.0 zip was
  re-fetched from Zenodo 12921216; it matches the VPS SHA-256 and the Zenodo
  MD5. In all, 109,439 of the 109,440 VPS-listed files match; the remaining one
  is the project's own SPHAR source-manifest.json.
- Next: retrieve the knife-v4 dataset (manifest aaf8d3c7…) from the Uncle Bao
  machine, plus the VPS pack and the Kaggle knife-v2 output. Retrieve the knife-v4 dataset manifest (`aaf8d3c7…`) from the Uncle Bao
  machine, the VPS pack and the Kaggle knife-v2 output.

## Fast box-drop fall hint, display only (2026-11-26)

The owner reported real falls labelled "Ngồi" with no skeleton. In response, the
camera now runs a box-motion check on the tracked people
(`lib/ai/fast-drop-check.ts`). It flags a standing person whose box top drops
fast while the box widens and the feet stay put, confirmed on a second low box,
who then stays low for 2 s. That person gets one line in the action trial panel:
"Nghi ngã nhanh theo khung người, cần kiểm tra". The hint is never an event,
alert, Messenger message, call or BehaviorKind. Box cues need 5-10 samples a
second, so the check pauses and says so below about 4.5 samples a second. A
camera gap clears it.

The rule is Codex's fast-box rule with its thresholds unchanged. Claude added the
2 s "stays low" check, locked on development clips. It was measured on public
data only (Claude research branch `claude/optimistic-pascal-e6fk3v`, report
`reports/fall-eviora-20261126.md`):
- **EVIORA-HAR, real falls, camera partly hidden by a chair:** 30-31/45 within
  3 s at 5-10 Hz.
- **EVIORA-HAR, real falls, full view:** 8-10/45.
- **EVIORA-HAR, older adults' daily activities:** 0/60 walking and lying down on
  purpose, 2/30 stand-to-sit.
- **Public validation non-falls:** 11/312 at 10 Hz. Kneeling (3/4) and bending to
  pick something up (2/4) remain the open gap.

Clean test after shipping (rule unchanged, scored once, `reports/fall-fastdrop-clean-20261126.md`):
- **UB-SuitFall:** 42/60 falls got the hint, 31 within 3 s; non-falls 2/48
  (lying down 2/6; picking up 0/8).
- **Le2i:** 69/130 falls got the hint, 26 within 3 s, median 3.1 s after the fall
  starts, because the hint waits 2 s after confirmation; non-falls 3/60.
- **URFall:** non-falls 7/40, all crouching or going on all fours; falls 1/30,
  because the clips are too short.
- **HQFDS:** clips of about 3 s are too short for the rule (0/263 falls, 0/237
  non-falls).

Overall 12/385 non-falls (3.1%) at 10 Hz, so it stays a display-only hint.

On HAR Politehnica (CC BY 4.0), the hint fired on none of 319 clips of quick
squatting, toe touching, sitting down, standing up and staggering. That
includes 143 held-out clips (`reports/fall-squat-20261126.md`). People who come
back up within 2 s do not trigger it. Staying down on purpose (kneeling, all
fours) still does.

Wide-box and MediaPipe hip-height checks were tried as a third signal and
rejected: both lost real falls across camera views. Neither is measured on the
owner's UGREEN/Imou cameras. The TypeScript port matches the Python reference on
31 public clips (`tests/fixtures/fast-drop-parity.json`).

## VisionAI Desktop 0.2.13

The dashboard can opt in to a higher-sensitivity fall preview before the camera
starts, with screen-only results for that run. The runtime uses the pose
transition and one-scoring rule from 904764b, and dispatch remains blocked for
the preview. The regular setting retains its two-scoring confirmation. On
the paired 100-clip benchmark the preview caught 27/45 falls on time with
9/55 false clips. The nine-branch offline reference caught 43/45 with 34/55
false clips. [Paired benchmark](reports/fall-head-to-head-20261125.md).

## Windows Desktop 0.2.12 audit (2026-11-25)

Integrated fair rescans when two people swap tracks and kept uncertain names
qualified until confirmed by a face. Delayed scans are discarded after a
tracker reset. A face-worker failure releases pending enrolment, and a worker
created by enrolment is reused by the camera and stopped when no longer needed.
The two-person browser replay exercised enrolment, side-by-side labels, position
changes and camera stop. The existing alert routing was checked with simulated
providers and the native Electron self-test exercised FFmpeg and camera storage.
The Expo app typechecked and exported iOS and Android bundles.

Claude's independent replay measured 15/43 falls caught and 4/40 false clips
for the deployed pose runtime, versus 26/43 caught and 6/40 false clips for
experimental candidate 904764b. The candidate is held for research. See the
Claude branch report at ce91f59 for the protocol and per-source counts.

## Windows Desktop 0.2.11 (2026-11-25)

The face worker sends each ArrayBuffer once when the pose has visible shoulders
and hips but hidden legs. In that case the upper and lower clothing histograms
share one array. The Windows bundle was installed and started from the Desktop
shortcut. A simulated camera with two public portrait fixtures identified both
people on their posture overlays and identified them again after they changed
sides. The 1,364 web tests passed, including a worker transfer regression test.

Fall decisions still use the 0.2.10 pose model and the opt-in trial alert.
The saved Desktop Messenger settings were preserved and the alert routing tests
used simulated providers. The Desktop configuration is missing at least one
required Twilio voice setting.

## Names on actions, opt-in fall alerts, small-face check (2026-11-25, later)

The fall/running trial panel and video labels show a recognised person's name.
An opt-in "Gửi cảnh báo khi nghi té ngã (thử nghiệm)" (off by default) sends each
trial fall as a danger alert marked "thử nghiệm, cần kiểm tra", with the name,
through history, Telegram and Messenger; the trial still is not a BehaviorKind.
Small-face LFW check (faces shrunk to 24-80 px, JPEG): 0 false accepts at every
size, misses 27.5% at 24 px and 3.5% at 40 px, so the face minimum is now 24 px.
Details in `reports/face-identity-20261125.md`.

## Messenger pairing for the Page "Vision" (2026-11-25, later)

Owner confirmed the Messenger target is the Facebook Page "Vision". Getting the
owner's page-scoped id and living with Meta's 24 h window were the practical
blockers, so the dashboard now has a "Cảnh báo qua Messenger" panel: it shows a
one-time code (VS-XXXX-XXXX, 10 min, stored hashed, cancelled after 20 wrong
tries) that the owner sends to the Page; the public webhook
`/api/messenger/webhook` accepts only Meta-signed requests (fail-closed without
`MESSENGER_APP_SECRET`) and makes that sender the recipient, replies to confirm,
and refreshes the window on every later message. The panel shows when the window
closes and sends a test message; the PSID never reaches the browser. Needs the
three Meta values on Vercel and the webhook declared (`docs/messenger-setup.md`);
not yet exercised against Meta live from here.

## Known-person recognition: face, continuity, clothing, Messenger (2026-11-25)

Owner asked for face enrolment that then recognises the person's actions even
without a visible face and sends who/when/where alerts to Messenger. No face
feature existed on any pushed branch (Codex's 2026-11-24 work was not pushed).
Added: a consent-recorded enrolment panel storing only SFace embeddings
(`/api/known-people`); a face worker (YuNet + SFace, OpenCV Zoo, MIT/Apache-2.0,
hash-pinned) naming a track after two agreeing matches at cosine >= 0.40 with a
0.05 margin; a continuity handoff that keeps a face-confirmed name when the same
person reappears within 8 s at the same place; clothing colour on the body,
reported only as "có thể là"; names, method, camera and date/time on alert
labels, history, Telegram and a new Messenger channel.

Shipped TypeScript face pipeline on LFW: 99.45% (OpenCV 99.42%); 0/3,000
different-person pairs accepted at 0.40. Clothing alone on GMDCSA-24 at the
shipped point: 231 right, 40 wrong, 2,769 abstained, hence the hedged wording.
Browser run: an enrolled person named from the second scan, another person
never confused and marked "người lạ". Not measured on the owner's camera;
Messenger delivery untested without a Page token (24 h window applies).
Report: `reports/face-identity-20261125.md`.

## Fall recall raised with a rapid-transition check (2026-11-25)

Owner asked Claude and Codex to keep upgrading recognition until it is real, not
a demo. Codex's work from 2026-11-24 was never pushed and was not reachable from
this cloud session, so Claude continued alone from `e677b7d`. All public data was
re-fetched with publisher hashes (CAUCAFall and Running Posture via Mendeley,
SPHAR and GMDCSA-24 via GitHub) and the shipped model reproduced its recorded
replay exactly (fall 16/31 val, 9/23 test).

Most missed falls already had a classifier score of 0.98 or more; the hand-made
motion rule rejected them (chair falls rotate the torso without dropping the
hips; falls towards the camera keep the torso upright in the image). The rule
now also accepts a 40 degree torso rotation or a hip drop of 30% of body size
within 1 s, while static or slow lying still never qualifies. The classifier was
retrained with deliberate lie-down windows weighted 5x; validation chose fall
threshold 0.95 (running 0.8 unchanged).

Exact runtime replay: validation falls **16 -> 23/31**, false 1 -> 1/91; test
**9 -> 13/23**, false 2 -> 2/81; running unchanged (6/7, 0 false). The test split
was opened twice during development, so it is reused evidence, not a blind
holdout. Lying down on a bed is still the main confusion and 10/23 test falls are
still missed. Still screen-only: no alert, Telegram or BehaviorKind. No owner
camera (UGREEN or Imou) measurement yet. Report:
`reports/fall-transition-20261125.md`; receipt
`reports/fall-transition-20261125/verification.json`.

## Fall model fusion and external benchmark (2026-11-23 to 2026-11-25)

Offline fall experiments replayed historical pose and RGB checkpoints
alongside new image, motion and temporal classifiers. The primary training
cohort contains 252 clips. The Essex extension brings it to 300 clips.
Configurations use 90 validation clips. The original public benchmark has
225 clips and the two first confirmation cohorts add 72 clips. The fully
merged legacy and new branches caught 32/36 falls on the first confirmation
cohorts and raised alerts in 14/36 daily-activity clips. A second pass
reweighted 77 confusable training clips and recovered one of those misses.
The resulting six-branch configuration was frozen before a new 60-clip
EVIORA-HAR evaluation from 20 unseen participants. It caught 23/30 falls and
raised 11/30 false alert clips. Every false alert came from the occluded
camera view. The nine-branch follow-up caught 13/15 falls and raised 4/15
false alert clips on the final reserve of unseen participants. The reserve
caught 9/9 falls in the full view and 4/6 with partial occlusion. The target
of over 90% event recall remains unverified on a new cohort. The candidate
remains offline.
See `reports/fall-fusion-20261123.md` for data sources and event-level results.

## Public fall training and evaluation (2026-11-23)

Two fall classifiers were fitted on 140 public recordings, with disjoint
participant groups for validation and evaluation. The selected gradient
boosting model caught 7/25 falls with 1/30 false alert clips at normal pose
cadence, and 4/25 with 0/30 at slow cadence. The installed model caught 6/25 and
3/25 on the same videos. The new model has not been promoted. See
`reports/fall-public-20261123.md` for the data sources and reproducible workflow.

## Desktop Messenger notifications

Windows Desktop 0.2.9 retains each confirmed fall for the existing 2 s
freshness window even when the next pose scores below the threshold. The
overlay can show that confirmation and the desktop alert still needs a fresh
camera frame with the same tracked person. Track resets invalidate pending
confirmations. The action panel shows slow pose intervals and the minimum
sample count. The fall classifier and motion thresholds are unchanged.
Local browser replay fed GMDCSA-24 Subject 4 Fall 01 through the webcam
pipeline with outbound notification providers disabled. One run during
installer packaging reached a displayed 100% model score and produced no
confirmed alert. A run after packaging showed the fall overlay and stored
one alert with an evidence image. The physical webcam was idle.

Windows Desktop 0.2.8 sends a private evidence attachment for confirmed
knife-holder and sitting-phone alerts and for a qualifying fall trial episode.
Fall alerts require a fresh pose score on a still-visible track and opt out
with the existing action trial switch. The fall model remains experimental.
The first fall or knife alert can also queue one Twilio call to the operator
when calling credentials are configured. An image failure does not retry the
call. The spending guard permits up to two new calls per minute.

Windows Desktop 0.2.7 adds **VisionAI → Thiết lập Messenger**. Enter the Page
ID, Page access token and recipient PSID in `desktop.env`, then send a test
message before choosing Messenger as the active notification provider.
Camera and armed Wi-Fi alerts use the same Meta Send API transport. The
transport sends text in Meta's standard 24-hour window and leaves evidence
in VisionAI's history. A live send requires an authorized Page and recipient.
The web test suite covers provider isolation, missing configuration, rejection
and duplicate requests. The installer builds with Next.js 16.4.6.

## Face identity and live behavior trial

The camera dashboard has a **Quét khuôn mặt** button beside the camera controls.
It opens the **Khuôn mặt và hành vi** panel, enables face recognition, and starts
the selected camera if needed. Enter a display name and confirm consent.
Keep one person in view for three usable samples. A profile can be deleted from
the panel. Profiles are tied to the browser and site origin and contain the
name and numerical templates. Face scans use fresh video frames directly and
show their own face boxes. Two matching scans confirm a name even when the
behavior pipeline is slow or has no body detection.

The live panel combines identity with posture, held object and zone signals
when a recent body box can be assigned unambiguously. The existing fall and running trial labels retain
their trial status. Named results remain on the dashboard and are excluded
from alert evidence and delivery. Accuracy on physical cameras is unmeasured.

## Recovery after owner reports no fall/running result (2026-11-01)

Owner runs in place with legs visible but sees neither action. Three runtime
defects were found: pose target selection rejected full-body portrait/wide-lying
boxes larger than the frame's short side; a 400 ms CPU pose run plus 2x backoff
could never supply four poses in the 3 s action window; confirmed actions had
no label on the video (only the separate trial panel). Full ROIs are now padded
to square in the worker, capped at 768 px with landmarks mapped back to the
original frame. Action-active CPU rest is 0.5x latency; posture-only rest,
watchdogs, generation checks and alert rules remain intact.

Screen-only confirmed trial labels now appear on the matching person's box.
The panel distinguishes no skeleton from insufficient history and shows pose
and scoring counts plus rejection reasons. Running no longer requires sampled
ankles to cross at ~3 Hz; it needs several visible moving-leg intervals and
the classifier. Falling still requires hip drop plus tilted/near-floor posture,
now also a fast downward interval; that evidence lasts at most 1.2 s to allow
the classifier to peak. A slow lie-down is not a fall. No track identity is
transferred between people and no alert integration is added.

Weights are unchanged. Validation-only thresholds under a 2% false-clip cap,
with lower threshold winning otherwise equal operating points: fall 0.85,
running 0.8 (score is not calibrated accuracy). Fixed test pose replay: fall
8 -> 9/23, false 0 -> 2/81; running 5 -> 6/7, false 0/97. 83 unscorable test
clips remain separate. This repairs input/display/scheduling; it does **not**
establish reliable fall recognition or accuracy on the owner's camera.
Current evidence and verification: `reports/action-recovery-20261101.md` and
`reports/action-recovery-20261101/verification.json`. Prior entry below describes
the stricter superseded trial. Production stays screen-only, never automatic.

## Owner refinement: conservative fall/running camera trial (2026-11-01)

Supersedes the fight/fall trial immediately below. Owner clarified that the
priority is **falling and running with fewer confusions**. Retrained on the
permitted existing sources plus Running Posture Analysis v1 (Ian Chester
Tabumpama, CC BY 4.0): all 93 publisher hashes verified, 33 numbered-runner
clips grouped by runner (20 train / 6 validation / 7 test), 60 identity-unresolved
clips benchmark-only. The three fitted classes are fall, running and combined
normal; fighting is inactive in this trial. No new automatic alert BehaviorKind.

Logistic regression beats HGB on validation runtime recall at zero false
positives (fall 17/31 vs 15/31, running both 6/7). Runtime thresholds selected on
validation only: fall 0.975, running 0.995. Require own-track hip drop plus tilted
or near-floor posture for falling; visible cyclic leg motion for running; two
or more scored runs spanning 0.3 s (fall) / 0.8 s (running). Missing pose, gaps
and tracker reset break confirmation. The visible panel explains pending or
missing motion evidence instead of treating a high model score as detection.

Exact TypeScript replay of fixed test pose streams: fall false clips **5 ->
0/81**, but caught falls **14 -> 8/23**; running caught **5/7**, false **0/97**.
Another 83 test clips cannot be scored and are reported separately, not counted
as correct negatives. Running's 60 benchmark-only treadmill clips: 56 caught;
cross-family identity overlap is unknown, so this is not an unseen-person claim.
This is a deliberate low-false-positive trial with substantial missed falls,
not a general accuracy improvement or physical-camera validation. Previous
held-out clips are reused regression evidence, not a new independent holdout.

Model is hash-pinned, 23,713 bytes. Default-on trial remains screen-only with
opt-out, Stop/reset and stale-result expiry. Report and reproduction:
`reports/fall-running-20261101.md`; verification receipt:
`reports/fall-running-20261101/verification.json`.

## Owner camera trial: retrained fight/fall visible by default (2026-11-01)

Owner asked to retrain the experimental actions and put them into main for a
camera trial. Re-fetched the permitted SPHAR subset and GMDCSA-24 and added
CAUCAFall's 100 videos/labels (publisher SHA-256 verified). MediaPipe Full at
3 Hz, browser-cadence sampling, gradient boosting selected on validation.
CAUCAFall importer now converts first-fall frame to seconds using actual video
FPS; missing annotation/FPS fails instead of silently training a bad label.

391 train / 114 validation / 97 test clips were scorable, plus 276 benchmark-only.
On the same new skeletons, old -> new: fight 7 -> 8/9 caught, false 0 -> 1/88;
fall 12 -> 16/23 caught, false 4 -> 5/74. **BIT outside-source fight false
positives increase 5 -> 37/175** (caught 12 -> 34/97). Validation selected the
more sensitive fight threshold 0.05, fall 0.75. Not qualified for automatic alerts.

The main dashboard now defaults the visible "Thử nhận diện hành động" panel on,
with a per-run opt-out. It shows current scores, suspected fight/fall, track ids
and counts; scores expire, and Stop clears the live result. It still has no
alert/Telegram/storage route and adds no BehaviorKind. Generic punching,
slapping and weapon holding remain unavailable. Build flags can disable it.
Guide: `docs/action-camera-trial.md`; full evidence and limits:
`reports/action-camera-trial-20261101.md`. The latest release/verification receipt
is `reports/action-camera-trial-20261101/verification.json`. Earlier shadow-off
entries below are historical; no physical-camera accuracy has been established.

## Action shadow in the dashboard: fight/fall counted, never alerted (2026-10-28)

Owner asked for step 3 of the pose candidate: a browser port plus a shadow run to
measure false alarms on the office camera. The pose worker measures each person
about once a second (three times with the shadow on), not the 10 Hz the first
candidate was trained on, so features became per-second over 3 s windows and the
model was retrained on skeletons thinned to 0.33-0.6 s gaps. Inside the training
data that costs little (fight AUROC 0.994, fall 0.970 out-of-fold); on the unseen
BIT-Interaction set it is still weak (fight AUROC 0.69, 15/107 caught, bending
flagged 9/32). `lib/ai/action-features.ts` matches Python to 1e-9 and
`lib/ai/action-model.ts` matches scikit-learn to 1e-6 on a committed fixture.

`NEXT_PUBLIC_VISIONAI_ACTION_SHADOW=on` (off by default; needs pose) loads the
hash-pinned 1.5 MB model, raises pose to ~3/s and adds one diagnostics row with
windows scored, events per hour, pose cadence and the last three events. No alert,
storage, Telegram or `BehaviorKind`; a test pins that the decision and behaviour
engines cannot see it. Web 1,306 tests, TypeScript, ESLint, both builds, HTTP E2E,
model gate and the Python suite pass; headless Chromium with the flag and a fake
camera loaded the model and scored windows without page errors (CPU-only, so it
proves plumbing, not detection). Not enabled in production by this change and not
yet run on the office camera. Guide: `docs/action-shadow.md`; report:
`reports/pose-action-shadow-20261028.md`.

## Pose action metric correction (2026-10-28)

Codex independently recounted Claude's saved action-candidate evidence and
fixed window macro F1 to include classes seen only in truth or predictions.
HGB validation macro F1 is 0.4724 (previously 0.6613); test is 0.5486 (previously
0.64). Clip counts, AUROC, thresholds and chosen model are unchanged. Original
evaluation JSON and scores remain intact; hashes and the corrected calculation
are in `reports/pose-action-candidate-20261028/metric-audit.json`. A regression
fixture catches both missed and spurious classes. No real-data inference,
retraining, model promotion or runtime change accompanies this correction.

## Pose action candidate: danger and normal actions trained (2026-10-28)

Owner asked (Claude with Codex) to train more data for dangerous and normal
actions. Codex was not reachable from this cloud session and the 2026-10-27 MEVA/
CAUCAFall copies live only on the owner's machine, so Claude re-fetched what is
licence-compatible and reachable: a filtered SPHAR checkout (UT-Interaction
punch/kick/push vs handshake/hug/point, VIRAT walking/running/car/gesturing,
MEVA sit-downs; BIT-Interaction and CASIA as benchmark only) and GMDCSA-24 falls.
MediaPipe Full skeletons (the shipped model) at 10 Hz, 2 s windows, 230 body-unit
and two-person features, gradient boosting chosen on validation.

Within the training datasets, on unseen recording groups: fight AUROC 0.998
(60/60 caught, 2.0% false alarms), fall 0.988 (88%, 3.3%); fixed test fight 9/9
with 0 false alarms, fall 9/15. **On a dataset never trained on (BIT-Interaction)
fight AUROC is 0.68: 37.5% caught, 15% false alarms, bending flagged 23/42.**
So it is a candidate, not promoted: nothing loaded by the dashboard, no
`BehaviorKind`, punching/fighting stay fail-closed. VIRAT/CASIA people are too
small for MediaPipe (376 trainable clips gave no skeleton). Next: rerun with the
owner's local MEVA (pick-up = the bending look-alike) and CAUCAFall manifests —
same command, in `docs/pose-action-training.md`. Report:
`reports/pose-action-candidate-20261028.md`. Python suite and ruff pass locally;
no deployment.

## Release verification: camera lifecycle and performance (2026-10-27)

Owner authorized review/optimization with real Claude and production deployment
without another confirmation. Claude independently reviewed the integrated audit,
implemented desktop/query fixes and re-reviewed the final scoped changes. Codex
completed and tested the integration. Camera starts now retain resource ownership
and actual opened-camera identity; urgent push bypasses the history backlog;
desktop navigation stops orphaned FFmpeg; native HLS refreshes/retries; knife
workers recover bounded hangs and reject bitmaps from a replaced transport.

Telemetry schema work is shared per adapter (100 read/write pairs: 401 -> 201
adapter calls); searches hydrate only final images, keeping image/metadata from
one row read; voice counting reads no images. Wi-Fi UI polling is single-flight,
bounded and visibility-aware; FPS publication runs once a second. Mobile tooling
advisories are patched, with audit in CI. No model/threshold changes.

Local: 1,292 web tests, Python 381 tests/82 subtests, desktop compile/typecheck, 20 Electron selftests, mobile
tests/typecheck and Android/iOS JS bundles, builds/lint/HTTP smoke pass. Chromium
with a synthetic camera verifies login, real model loading, running/Stop, 390 px
layout and session API. No physical-camera/phone/board verification. Desktop 0.2.3
local NSIS build hit spawn UNKNOWN at uninstaller creation; use the existing
Windows CI artifact rather than treating its partial .exe as a verified installer.
The unchanged firmware source now has a green Linux firmware run on 6fea0fd
(40466430843); the local Application Control restriction remains. The two public
dataset commits added during this work are preserved and Python was rerun on them.

Target is the existing visionai production project/domain. Live deployment and CI
receipts are recorded in the owner's workspace reports/optimize-deploy-20261027;
see `reports/optimization-deployment-20261027.md` for scope, measurements and limits.
Earlier status entries below describe their own pre-deployment checkpoints.

## Security and data audit with real Claude (2026-10-27)

Local source fixes on main cover bounded streaming JSON reads, IPv6 /64 login
throttling, exact public-route matchers, media MIME/timeouts, missing same-origin
guards, remote DB initialization failures, model transition compare-and-set,
notification claim ownership and bound JSON query paths. Desktop 0.2.2 uses
Electron 44.9.3, validates RTSP/ONVIF before FFmpeg, preserves corrupt/opaque
camera data, revokes deleted-camera HLS views and redacts returned PTZ errors.
Dataset exports include all reviewed rows; continuous sessions and published
holdouts are protected, current labels replace old base rows, publication is
exclusive with manifest last, and Python downloads/splits/state are validated.
Firmware source now requires HTTPS even for stored pairing and refuses redirects.

Real Claude independently audited three areas, then began edits before reaching
its session limit. Codex completed and verified the final changes. Details and
remaining limits: `reports/security-data-audit-20261027.md`. Web 1,265 tests,
Python 371 tests/82 subtests, lint/typechecks, Next/Vinext builds, nine HTTP E2E,
model manifest, desktop 24 Node tests and 19 Electron selftests pass. Installer
0.2.2 is local and unsigned. No push, deploy, firmware flash or real-device test.
Firmware target compile is unverified: Windows Application Control blocked a
compiler child process. One preexisting unpatched build-only advisory exception
remains; web audit is clear and desktop high gate passes with that exception.
Remote CI still describes b9e6ab7, not these local fixes. This supersedes the
Electron runtime release blocker recorded in the earlier local status below.

## Codex + Claude: truthful recovery and stopped status (2026-10-27)

Real Claude Code independently reviewed the current dashboard and identified two
status bugs; Codex reproduced the rebuild bug with a failing test, implemented
both fixes, and Claude reviewed the changed code again without finding a regression.
Required-model loading now reads preparing even while the previous React run
state remains true. The next successful frame clears only its own transient
error, preserving a different camera/stream error; a deliberate Stop clears the
banner, while internal failure teardown keeps its diagnostics.

Local validation on top of b9e6ab7: 1,207 web tests, TypeScript, ESLint on the five
changed source/test files, secret guard, Next and vinext builds, nine HTTP E2E
checks; desktop build-config tests 8/8 and desktop test typecheck also passed.
Claude's review session was 89c2e003-efe6-4741-9bc8-6b15713960e6; full review and
validation artifacts are in the owner's New project 3 workspace under
reports/codex-claude-readiness-20261027. This fix is local, not deployed.

Independent release blocker: GitHub verify passes on b9e6ab7, but VisionAI CI
run 40440307107 fails its Electron dependency audit (GHSA-jr5w-w6x2-84p9,
installed runtime below patched 44.9.1). Web and training-policy jobs pass.
No real iPhone or office RTSP validation was performed in this collaboration.

## Dashboard redesigned as the "Control Desk" (2026-10-27)

Owner's master prompt and mockup. `app/page.tsx` keeps every handler and feature flag; only the
layout changed: header with source chip and a four-state monitor chip (`app/monitor-status.ts`:
Chưa chạy / Đang chuẩn bị / Đang giám sát / Mất tín hiệu·Lỗi), video with start/stop in the control
row, status and the 8 most recent alerts in the right column (mounted once), zone and capability/
diagnostic panels in closed `<details>` below. New palette in `app/globals.css` (no gradients or
glows); login page restyled to match. Fixed on the way: the idle danger readout claimed "An toàn"
before any scan; a frozen running stream still read "running"; the header claimed private
processing even for Imou Cloud; alert cards and the evidence dialog were not keyboard-operable;
history was labelled browser-local though it comes from `/api/alerts`; a 4:3 feed overflowed the
16:9 stage and was clipped (letterboxed now, pinned by `app/control-desk-layout.test.ts`).
At 1440x900 the alert list starts at y≈535 (was ≈2094); at 320 px at ≈1264 (was ≈3172).

Checked: web tests 1206/1206, typecheck, ESLint, secret guard, `next build`, `vinext build`, E2E
smoke; Chromium with a fake camera (COCO image) at 1440/768/390/320: boxes on the people, video and
canvas the same box, no horizontal scroll, stop clears to "Chưa quét", a paused video shows
"Mất tín hiệu". **Not verified on a real iPhone or on Desktop 0.2.1 with the office RTSP camera.**
Details, screenshots and rollback: `reports/visionai-control-desk-handoff.md`.

## More public action datasets registered (2026-10-27)

Owner asked for more dataset sources for other actions. Eleven sources were added to
`training/real_cctv_sources.json` with licence gates, summarised in
`docs/action-dataset-sources.md`. Enabled by default (commercial-compatible): MEVA
(CC BY 4.0; sit down/stand up, phone, pick up/abandon/steal object, door entry, embrace as
fighting hard negative), CAUCAFall (CC BY 4.0, falls on a HIKVISION IR camera) and
GMDCSA-24 (MIT, already behind `fall_r3d18_v2`). Needing a licence review: Surveillance
Camera Fight (YouTube clips) and a Roboflow smoking set. Research-only: Bus Violence,
AIRTLab, RWF-2000, UR Fall, OmniFall, PYSKL 2D skeletons. No behaviour added,
fighting/punching/slapping/holding_weapon stay fail-closed.

Downloaded the same day into the main checkout's `datasets/external/` (gitignored, details
under "Local copies" in `docs/action-dataset-sources.md`): a 65-clip MEVA subset (10.1 GB,
every clip matches its S3 ETag) with at least 200 instances each of sit down, stand up,
texting, phone call, pick up and embrace; and all of CAUCAFall (40,209 files, 8.3 GB,
every file matches Mendeley's SHA-256).

Then converted into `behavior-dataset/` (media and manifests gitignored, rebuilt by
`training/ingest_meva.py` and `training/ingest_caucafall.py`):

- **MEVA**: 3,993 actor-cropped clips across bending, standing_up, sitting_down,
  using_phone, calling_phone and hard-negatives (embrace). Split 70/15/15 by date/time
  window, so a moment seen by several cameras stays in one split.
- **CAUCAFall**: 100 clips split by subject 6/2/2. The five fall directions go into a new
  `falling` folder for the fall model; kneel and hop go into hard-negatives.

Leakage check passes for both. Nothing trained; per-split counts are in
`docs/action-dataset-sources.md`.

## iPhone/iPad: knife detector back, inside the page's runtime (2026-10-22, night)

Owner asked to integrate the knife model on the phone. It had been off on iPhone/iPad because it ran
in a worker with a second ONNX Runtime, whose 4 GB shared memory iOS WebKit refuses. Now on those
devices `app/knife-inpage.ts` hosts it in the page's existing runtime: no new WebAssembly memory,
WASM provider only (the knife model on the page's WebGPU provider once corrupted the shared heap),
every create and run under the same runtime lock. It answers `KnifeWorkerClient` through the same
message protocol, so freshness (1.5 s), confirmation and restart rules are unchanged; the client
takes the host plus a 1.5 s scan spacing and one crop per scan, because a CPU run on the page
thread blocks it while it lasts. PCs keep the dedicated worker; `app/knife-worker.ts` is untouched.

Checked in headless Chromium with an iPhone user agent and an upright fake camera: model verified
and loaded, scans ran without errors (~0.9 s per crop, CPU), but every result arrived older than
1.5 s and was discarded, because there the people model also runs on CPU and they share the runtime.
The PC worker path in the same environment also discarded 46 of 48. On the iPhone the people model
runs on WebGPU, so it depends on the knife CPU time there. **Unverified on a device**: the
"Hiệu năng" row shows `dao wasm · chạy N · … · cũ M`; many "cũ" and no "chạy" means results are
too late on that phone.

## Phones and tablets: standing person with feet cut off reads as standing (2026-10-22, night)

Owner's iPhone screenshot: a man standing next to the camera, whole body visible except the shoes,
read "Chưa rõ tư thế". `inferCoarsePosture` calls any box touching a frame edge unknown, and an
upright phone camera cuts the feet of anyone standing near it. Cutting only shortens a box, so a box
cut only at the bottom (head inside, sides inside, not a sliver) that is already at the 2.3 standing
ratio is standing; a seated body never gets that narrow. On by `bottomCutStanding`, passed only on
iPhone/iPad/Android; PC/laptop keep the old rule (owner asked not to change PC). His box: ratio 3.9.
Chromium, 720x1280 fake camera of that frame with the shoes cut: iPhone UA "Đứng", Windows UA
"Chưa rõ tư thế" as before. Not verified on the iPhone.
Seen, not changed: a crowd still pending confirmation already shows "Cảnh báo: 4 người" under the
"ỔN ĐỊNH" pill (shared with PC).

## Phones and tablets: closer phone scan in upright frames (2026-10-22, night)

Owner asked to improve phone recognition on phones only, leaving PC/laptop unchanged. An upright
720x1280 frame is letterboxed to 360x640 in the 640 px COCO input, so objects reach the model at
about half the size a landscape PC webcam gives them. `app/phone-tiles.ts`: on iPhone/iPad/Android
only, when the whole frame finds no phone, every other cycle runs COCO once more on one full-width
square of an upright frame (three squares, top/middle/bottom, in turn; stays on the square that is
finding a phone). Tile boxes go through the same phone verifier, count after two agreeing scans of
that square and are held 1.2 s, like the PC fallback scan. PCs and landscape frames never tile.

Measured on the owner's iPhone screenshots (scene shrunk inside a 9:16 frame to simulate distance):
held phone at 50 % and 40 % scale, whole frame 0.13 / 0.05, best tile 0.54 / 0.45 (threshold 0.36);
desk phone 2 of 5 scales recovered, none lost; 30 tile scans of two phone-free scenes peaked at 0.064.
Edge-on, motion-blurred phone right in front of the lens: 0.02 everywhere, not fixable this way.
Chromium with a 720x1280 fake camera of the 50 % scene: iPhone UA drew the phone box and started
the "ngồi cầm điện thoại" verification; Windows UA on the same video unchanged (no box). No FPS
change seen in headless Chromium (0.6 both, single-threaded CPU); **real-iPhone FPS cost unmeasured**
(at most one extra COCO run every other cycle, only while no phone is found). Not a recall
measurement: a handful of frames from one office.

## People hidden behind people are no longer merged away (2026-10-22, late afternoon)

The owner asked why recognition is good at home (one person near a webcam) but poor on the office
Imou camera (now on RTSP through Desktop 0.2.1). Scoring the production YOLO26s on the owner's
screenshot of that camera: of five people, the model scored the man at the next desk 0.46 (over the
0.35 threshold) but the dashboard dropped him, because his box sat entirely inside the seated man's
box in front and `deduplicatePeople` treated any box >95% inside another as the same person. A
foreground person seen from behind got only a frame-wide 0.87 box (a model miss; that box is still
merged away, correctly).

Fix: a contained box is a duplicate only if it is also at least 20% of the outer box's area
(`PERSON_CONTAINED_MIN_AREA_RATIO`). Measured on 770 cached COCO val2017 images with people, same
decode as the dashboard, chosen on one half and confirmed on the other: people found 70.0 -> 72.9% /
66.0 -> 68.4%, overlapped people 57.5 -> 67.8% / 57.3 -> 65.3%, unmatched boxes +14 / +10 among
~1,450 / 1,600 people, count error 0.69 -> 0.62 / 0.85 -> 0.78. 0.25 gained a little more but
split the production torso-in-body duplicate in `vision.test.ts`. Scripts:
scratch `person_dump.py` / `person_score.py` (not committed). Not yet measured on office footage;
the model's own misses (people seen from behind, small far people) are unchanged.

Also checked: the knife detector runs on Desktop (Windows Electron is not treated as iPhone/iPad);
"Không khả dụng" under Nguy hiểm is punch/slap/weapon-holding, which have no production model.

## Desktop 0.2.1 installer; office Imou camera on RTSP/ONVIF (2026-10-22, afternoon)

Imou Cloud stopped serving video: the Open Platform account ran out of relay traffic (Imou error
11003, shown inside the stream), so the owner moved to the camera's local RTSP. Found on the office
Wi-Fi at 172.16.19.173 (MAC B4-4C-3B, ports 80/554/8086, Dahua-style RTSP digest realm, ONVIF
discovery works, clock in sync). ONVIF login then succeeded, but adding failed with FFmpeg's
"Error splitting the argument list: Option not found": the installed Desktop was the 2026-08-26
0.2.0 build that still passed `-stimeout`, which its bundled FFmpeg 6.1.1 rejects (reproduced
with that exact binary). Fixed in code long ago (8c09be6); there was simply no newer installer.

- Desktop 0.2.1 built locally with `pnpm --dir electron run pack` (unsigned NSIS,
  133,619,308 bytes), not published to GitHub Releases. Packaged `dist/rtsp.js` passes `-timeout`;
  its FFmpeg parsed the arguments and reached the camera (401 without credentials, as expected).
  Electron build-config 8/8, stream tests 17/17, selftest 12/12.
- 5df77f8: Desktop camera errors now show the real reason instead of "Không thêm được camera ONVIF."
  (Electron's IPC wrapper and library English used to hide it).

Not yet verified: install of 0.2.1 on the owner's PC, and the camera playing through it.

## iPhone: detection boxes hidden under the video (2026-10-22, night)

Owner's iPhone screenshot (Safari, back triple camera, WebGPU, 3/4 models, 5.4 FPS): the banner read
"Đang xác minh ngồi cầm điện thoại", so people and phones were being detected, but no box was on
the video. The overlay canvas was an unpositioned grid sibling of the `<video>`; iOS WebKit puts a
playing video in its own compositing layer and paints such a sibling into the layer beneath it.
`.source-video` / `.camera-canvas` are now `position: relative` with z-index 0 / 1 (geometry
unchanged, checked in Chromium). A test pins the order. Not verified on the iPhone yet. "3/4" is
expected there: the knife detector stays off on iPhone/iPad (see below).

## iPhone/iPad: home-screen app, screen kept on while monitoring (2026-10-22, evening)

Owner asked for the project to be usable on iOS. The hosted dashboard is the iOS path (the Expo app
still has no build). Added on top of the earlier iOS fixes:

- Add to Home Screen: `public/manifest.webmanifest` (standalone, dark theme, 180 and 512 px PNG
  icons; `public/icon-512.png` is `favicon.svg` rendered by Chromium in the apple icon's
  proportions) plus `appleWebApp` metadata and a `viewport` theme colour in `app/layout.tsx`.
  The manifest and new icon are exempt from the login redirect in `proxy.ts`, since browsers
  fetch the manifest without cookies; the E2E smoke now checks both are public.
- `app/screen-wake-lock.ts`: while the camera runs, a Screen Wake Lock keeps the screen on (Safari
  16.4+), re-taken whenever the page becomes visible again. A locked iPhone stops its camera.
  Refusal (low-power mode, older iOS) changes nothing.
- When iOS ends the camera track (Safari left or phone locked) the message says to turn the camera
  back on, not to re-plug a USB camera.
- `100dvh` beside `100vh` for the dashboard and login, so iOS Safari's toolbars do not add a scroll.

Verified: web tests 1,178 (4 new wake-lock tests), typecheck, ESLint, secret guard, vinext and Next
builds, E2E smoke; the served head carries the manifest link, apple title/status-bar and theme colour.
**Not verified on a real iPhone**: no iOS device or WebKit here. A home-screen app keeps its own
cookies, so the operator signs in once more there.

## iPhone/iPad: one ONNX Runtime, no knife detector, CPU retry (2026-10-22, later)

The owner reported that recognition does not work with the phone camera on iPhone. Not reproduced:
there is no iOS device or WebKit on this PC, and telemetry carries no error text. Fixed on the
leading hypothesis, at the owner's request. ONNX Runtime Web 1.27 only ships a threaded build that
always creates a shared WebAssembly memory with a 4 GB maximum, and iOS WebKit is known to refuse
these ("RangeError: Out of memory"), worse after reloads. The dashboard ran several of them.

- `app/apple-mobile.ts`: iPhone/iPad detection (also iPadOS asking for the desktop site) and
  memory-refusal detection. On those devices ORT runs single-threaded (no pthread workers) and the
  knife worker, a second ORT runtime, is not started; the knife row reads "không đánh giá được".
- Any device: when a required model fails on WebGPU at start, WebGPU is disabled and the start
  retries on CPU once. Before, a session that loaded on WebGPU and failed its first run failed every start.
- A memory refusal now says to quit the browser fully and reopen, instead of the generic message.

Checked on a local production build in Chromium with an iPhone user agent and a fake camera: one
shared WebAssembly memory, no pthread or knife workers, 3/4 models, ~4 FPS; desktop unchanged
(3 pthread workers plus the knife worker). Web tests 1,174, typecheck, ESLint, build, E2E smoke.
**Still unverified on a real iPhone**, which is the only test that settles the hypothesis.

## Phone readiness: iOS build prepared, Safari field zoom fixed (2026-10-22)

Audit of the phone story. The Expo app (`mobile/`) targets iOS and Android, but **no installable build
exists** (no IPA/APK in `releases/`) and it has never run on a physical phone. It only views cameras
saved in VisionAI Desktop through the opt-in Electron gateway, which needs a certificate the phone
trusts; Imou Cloud cameras are not reachable from it. The hosted dashboard is the way to use a phone
today.

- `mobile/eas.json`: `preview` (Android APK / iOS ad hoc for registered devices) and `production`
  (TestFlight via `eas submit`) profiles; steps in `mobile/README.md`. Building iOS still needs an
  Expo account and an Apple Developer membership; not run here.
- `mobile/app.json`: `NSLocalNetworkUsageDescription` (iOS asks before reaching a LAN gateway) and
  `usesNonExemptEncryption: false` (HTTPS only), confirmed in the introspected Info.plist.
- Expo 57.0.24 -> 57.0.31, expo-crypto 57.0.4, expo-video 57.0.5; Expo Doctor 21/21 (was 20/21).
- Web: iOS Safari zoomed into every focused field (login 14 px, dashboard 11-12 px). Touch screens
  (`pointer: coarse`) now get 16 px fields; mouse layout unchanged. Checked on a local production
  build in Chromium at 390 px: all fields 16 px, no horizontal scroll; at 1440 px sizes unchanged.

Verified: mobile typecheck, unit tests, iOS and Android Hermes export; web 1,168 tests, typecheck,
ESLint, secret guard, Next build. Not verified: real iPhone/Safari (WebKit is not available on this
PC), on-device model performance in Safari, EAS builds.

## Wi-Fi Sensing AI V3: learned-model benchmark on public CSI (2026-10-19, afternoon)

Owner directive: Claude Code supervises and reviews, Codex implements and trains. Both agents
actually ran: Codex CLI 0.162 (`exec -s workspace-write`, session resumed per review round) wrote
the code; its Windows sandbox is denied launching Python, so Claude ran every Python test and
benchmark on this PC and returned the logs. No GPU here (Intel UHD; CPU torch), so models are small.

| Task | Owner | Status | Evidence |
| --- | --- | --- | --- |
| Review of 7eb5a07 (trial + server empty calibration) | Claude | VERIFIED, 2 fixes | 9277557: an offline board's late calibration was pinned as operator-empty for 24 h; a retried post inflated trial coverage. Regression tests fail before, pass after. |
| WIFI-V3-T1 benchmark | Codex (code), Claude (runs, review) | VERIFIED as an evaluation; **no candidate** | `training/wifi_har/`, `reports/wifi-har-benchmark-20261019/` (README.md, EXPERIMENTS.md, compact JSON); 3 review rounds |
| WIFI-V3-T2 site-trial ingestion | Codex (code), Claude (runs, review) | VERIFIED (tooling); no site data yet | `training/wifi_har/site_trial.py`, `tests/test_wifi_har_site.py` (36 synthetic tests), `docs/wifi-trial-recording.md`; end-to-end on the real 2026-10-01 office C6 recording split into two trial exports: retried post de-duplicated, legacy clock mapped, leave-one-trial-out ran (scores meaningless: weak labels, 5-10 walking windows). One test assertion fixed by Claude. |

| WIFI-V3-T3 desk weak-label capture | Owner (started via Codex), Codex (converter), Claude (review) | PARTIAL: capture complete, comparison confounded | `scripts/record-wifi-site.py` reads the production board's full-rate reports over USB (COM3, no reset, no Vercel cost) plus this PC's input idle time and lock state at 1 Hz (no key or screen content). Capture 2026-10-19 16:00:52 to about 00:00:52 ICT, data outside the repo in `du-an-data/wifi-csi/site-2026-10-19/`. First 215 s: no board-clock gaps over 400 ms, channel 5. Labels are weak. Converter `python -m training.wifi_har.desk_sessions <capture> --out runs/wifi-har/<id>` (Codex, 2 review rounds; 126 Wi-Fi HAR tests): `desk_present` (unlocked, input within 120 s), `locked_away`, and `idle_long` (unlocked, idle ≥ 10 min, which mixes leaving with sitting still reading, so it is never merged with away), leave-one-30-min-block-out with a 10 min embargo, a time-only baseline and a segment-shuffle control. First 26 min, owner at the desk: 4,350 eligible desk_present reports, the full-rate heuristic reported presence on 97.6 % of them (MOTION 43 %). No away data yet, so no comparison exists. Full 8 h result (2026-10-21): the owner left at about 16:50 and the PC stayed unlocked and idle until midnight, so the one present-to-absent change coincides with evening; a time-only baseline (AUC 0.971) matches CSI logistic (0.969) and the shuffle control stays at 0.97, so no learned-model conclusion. Heuristic (descriptive): presence on 98.7 % of desk reports; on evening idle reports 1.00 until 19:00, falling to 0 by 21:30-22:30, then 17-25 % from 22:30 (unverified occupancy). `reports/wifi-desk-capture-20261019/`. Next capture needs several lock/unlock alternations during working hours. |

Claude's own attempts to start a multi-hour background capture, and to edit its own permissions, were refused by the
Claude Code safety classifier; the owner then started the capture through Codex. Codex's runtime copy fixed 64-bit
handle signatures in the recorder; the repository script is that exact copy (SHA-256 7efe847c…).

**T1 measured (public ESP32 CSI: BUET S3 lab, espectre C3/C5/C6/S3/ESP32 rooms; never the owner's
site).** Heuristic engine vs logistic, 1D-CNN, TCN, Transformer and CNN-Transformer on (A) what
firmware 0.6 uplinks (8 amplitude bins + jitter, 5 Hz) and (B) full subcarrier CSI (32 bands, 20 Hz),
with subject-, room- and dataset-held-out splits, both receivers of a session in one split, a
duplicate-window audit that refuses to score, and train-only augmentation. 286 primary fits (18 min)
plus 1,170 control fits (12 min). Claude recomputed the headline figures from raw confusion matrices.
- No learned model beat the heuristic on both empty false presence and static recall: 0/40 rows.
  BUET leave-one-subject-out macro-F1: heuristic 0.566, logistic A 0.619, logistic B 0.677, but
  logistic raises false presence (5/18 empty sessions mostly "present" vs heuristic 3/18). The small
  neural models are 0.13-0.46 and near chance across rooms and datasets.
- Full CSI (B) is not consistently better: ≥5 pp gain in 5/20 model/protocol pairs, none in every protocol.
  Giving the learned models the heuristic's empty-room calibration recording helps on both empty false
  presence and static recall in only 3/20 pairs.
- Uplink loss: production at 10 s posts delivers 25 of 50 reports (queue model reproduces the live
  25/post). Paired 25-report windows vs all 50: mean -0.006 macro-F1, 3/20 pairs lose ≥5 pp. Not the
  binding constraint today; no permanent 4 s cadence is justified.
- **Confound (Claude, from capture timestamps):** BUET's nine empty sessions were recorded in one
  15-minute block, sit/stand 16-93 minutes later, most walks 4.7 days earlier; espectre empties are
  mostly on other dates. A drift control (both classes empty, early vs late) is separable by logistic
  regression with AUC 0.87. Every public empty-vs-static figure is therefore CONFOUNDED.

**Answer to "is current CSI enough for a stationary person?": undetermined.** Public data cannot
decide it, and nothing here justifies a firmware change or a deep model. No model ships (BUET has no
licence, espectre is GPL-3.0); no inference was integrated, nothing changed in production, no board was
flashed. The ≥90 % macro-F1 target is not met on any grouped split.

**T2 (done, tooling only):** `training/wifi_har/site_trial.py` turns the dashboard's operator-labelled
trial export into benchmark sessions (dedupe, board-time mapping, guard and 130 s still-hold, windows never
cross segments, leave-one-trial-out) with an alternating protocol (background/walk/still repeated) so
time cannot stand in for the label; the dashboard trial panel now shows that alternating order. **Owner step that unblocks everything:** record two 10-minute trials
per `docs/wifi-trial-recording.md` on different occasions. If still vs background is not separable there,
the next lever is a debug build that streams per-frame subcarrier power over USB (`-DCSI_DEBUG_STREAM`),
which needs the owner's permission to flash.

Resume checkpoint: rerun nothing; full outputs are in `runs/wifi-har/` (gitignored: checkpoints,
predictions, `full-reports/*-full.json`). Regenerate the compact reports with
`python -m training.wifi_har.compact --primary runs/wifi-har/full-reports/summary-full.json --experiments runs/wifi-har/full-reports/experiments-full.json --out reports/wifi-har-benchmark-20261019`.
Codex briefs and logs for each round are summarised in `reports/wifi-har-benchmark-20261019/REVIEW.md`.

## Wi-Fi recognition: operator-empty server reference and measurable local trial (2026-10-19)

Owner priority: empty versus occupied (including stationary people), plus walking.
The owner clarified the office always has people: a quiet stretch cannot be
declared empty. The primary trial therefore captures the existing office background,
local walking, sitting still and leaving the board area; it requests full-rate
data without resetting the background or claiming an empty reference. An empty
reference is an optional operation only when the region is actually emptied.
Codex reproduced live production MOTION/PRESENCE but these are unlabelled conclusions,
not site accuracy. Real Claude Code was invoked for an independent audit; its account
returned a session-limit error (reset 13:10 Asia/Bangkok), so no new Claude review is claimed.

Fixed: the empty-room calibration button previously reset only the browser, leaving
the 24/7 server on its old reference. A same-origin authenticated server command now
waits 15 seconds for the operator to leave, ignores older queued reports, then takes
20 seconds of CSI. It refuses an armed board. This operator-declared empty shape
and noise reference survives quieter-window motion refinements and server reloads;
its 24-hour lifetime cannot be extended by refinements. Quiet occupied windows can
still lower motion thresholds but cannot replace that empty shape. Calibration and
missing input no longer count as observed quiet toward an armed episode.

The command also requests complete 4-second batches for ten minutes, disarmed,
without a dashboard or firmware update. Afterwards the normal 10-second cadence
returns. This is bounded: permanently increasing cadence would materially increase
function usage. Recorded office replay at three deterministic latency/retry seeds:
10-second cadence found 17/19 each, with 47% of queue lines dropped; 4-second cadence
found 17/19, 19/19, 17/19, with zero queue overflow. This is reused development data,
not a new real-site trial and not proof of stationary-person detection.

The dashboard can now record a ten-minute real paired-board trial with explicit
operator labels (empty, walking, still), raw CSI batches and server conclusions.
Labels use mapped board report time rather than HTTP arrival; duplicates, transition
guards and unready/lost data are excluded. Still-person agreement starts only after
130 seconds, beyond the occupancy hold. Exports include missing-data coverage and
point-sample agreement, and never claim independent validation. No notifications
are enabled by recording. Offline rescoring: `scripts/score-wifi-trial.ts`.

Not solved: stationary-person reliability at the owner's site. A gain-normalized
amplitude candidate raised BUET still-session detection 13/36 -> 18/36 but raised
false empty sessions 1/18 -> 2/18 and espectre 3/18 -> 4/18; rejected. Pinning a known
empty reference preserves existing public replay results, not an accuracy gain.
Next evidence in the shared office: background-only, local walking, sitting
still for three minutes, then background-only again. This cannot establish vacancy
accuracy or isolate one stationary person while others perturb the same link. A trained room profile or new
firmware feature is justified only after that evidence shows what separates classes.
Details, limitations and Claude handoff: `docs/wifi-recognition-validation.md`.

## Wi-Fi firmware 0.6.2: per-boot id (2026-10-19, not flashed)

Firmware 0.6.0 sends no boot identifier, so the server monitor told a reboot from a replayed post by
its counters, and an identical early-boot batch replayed minutes later passed for a reboot. Firmware
0.6.2 draws a random 32-bit `boot` id at startup (`esp_random()` with the bootloader entropy source on,
before Wi-Fi starts) and sends it on `hello`, `status` and `csi_features` (worst-case report line 374
bytes, under the 480-byte uplink limit). The protocol parser accepts it as an optional non-negative
safe integer; lines without it still parse. `lib/wifi-sensing/monitor.ts` stores the current and the
previous boot id per board and, when reports carry one, uses it as the epoch key: a new id is a reboot
at once, the same id with an already-counted `seq` is a replay, the previous boot's id is a late retry;
the counter heuristics remain only for boards without it. Regression tests cover the replayed early-boot
batch (rejected with ids, still taken without), an immediate reboot at a later uptime, a late retry of
the old boot, the 0.6.1 -> 0.6.2 change and millis() wrapping within one boot. The browser's
`PacketSequence` also starts a new epoch on a new boot id.

**Not flashed.** The deployed board still runs 0.6.0 and is treated by the heuristics until the owner
plugs it into USB (COM3) and it is reflashed with 0.6.2 and the owner's `wifi_secrets.h`; pairing in NVS
survives a normal upload. The sketch cannot be compiled on this PC (application control blocks
`cc1plus.exe`); `.github/workflows/firmware.yml` compiles it in CI.

## Wi-Fi sensing: the production board was refused; one-click recovery (2026-10-19, later)

Asked to test whether Wi-Fi sensing recognises for real: the Vercel request logs show the real board
posting every ~15 s and receiving **401 on every post**, already on the 2026-10-16 deployment. The
server had lost its credentials, so production never saw its data. Codex confirmed the mechanism:
each timed-out or repeated pairing left a device row and the five-device cap evicted the oldest,
i.e. the board in use. Fixed: a board that has posted is never evicted (unused pairings expire after
an hour, a full house refuses pairing), and refused boards are listed on the dashboard ("tự khai,
chưa xác minh") with **Nhận board này**, which adopts the board from the hash of the token it is
already sending; no USB needed. Security rules for adoption were set by Codex (handle-bound click,
unknown ids only, bounded writes, identical 401, unarmed start). Details: `docs/WIFI_SENSING.md`.
**Owner step:** open the dashboard, click "Nhận board này" on the board listed under "Board đang gửi
nhưng bị từ chối"; the board is accepted within a minute. Still not verified: recognition on the real
board after adoption.

**Adopted on production (03:24:19 UTC):** the owner clicked "Nhận board này"; the board's next post
(03:24:20) was accepted (202) and it has since posted exactly every 10 s, the monitored cadence the
server asks for, with no monitor errors in the request log. From 66b2328 the ingest route logs every monitor event and
a per-minute state summary (no ids, tokens or CSI values). First live readings, occupied office,
Monday 10:32-10:35 ICT: calibrated on its own, 3 automatic refinements, 25 reports per post, motion
threshold 0.042 / slow 0.107, state HIGH MOTION -> PRESENCE (motion 0) -> MOTION. So the server now
detects on the real board without any dashboard open. Not yet measured: accuracy against ground
truth on this board (an empty-room period and labelled walks); read the summaries with
`vc logs -p visionai --environment production --json` and filter `[wifi-sensing] monitor`.

## Wi-Fi sensing detects without a dashboard; 12 audited bugs fixed (2026-10-19)

The owner asked Codex and Claude Code to find the remaining hidden bugs together and to make Wi-Fi
sensing recognise for real instead of only showing a panel. Codex audited everything outside Wi-Fi
(read-only; its write access was refused by this session's permission classifier, so Claude Code
applied the fixes), co-designed the Wi-Fi change and reviewed the result.

**Wi-Fi sensing** (details: `docs/WIFI_SENSING.md`, "Server-side monitor"). The engine used to run
only in an open browser tab, so with no dashboard nothing was detected, stored or reported. Every
post from a paired board now runs the same engine on the server, with its state in Turso, events
recorded, and (only when the owner arms a board) one alert per motion episode written to the alert
history and sent to Telegram. Monitoring is on by default for up to two boards; the ingest response
asks firmware 0.6.0 for full batches every 10 s (4 s armed, 2 s watched), so no reflash is needed.
Scored end to end with the firmware queue model (`scripts/score-wifi-monitor.ts`): office walks
17/19 at 10 s posts; armed alerts BUET 23/24 with 0 false in 0.28 h, espectre 9/15 with 2 false in
1.67 h (all misses in one drifting C6 room). A motionless person is still not detected. Cost to
watch: one board at 10 s is ~260 000 function calls a month on Vercel Hobby. Not yet run against the
real board in production: the board was not on USB here and the production session was not
available.

**Fixed from Codex's audit** (each with a regression test): concurrent logins could check more
passwords than the 5-attempt budget (an attempt is now reserved before the password is checked);
Voice PTZ settings acknowledged writes that failed in deployments (now 503); a stale incident of an
old track id muted the next person's alert after a tracker reset; Telegram failures were reported as
delivered and a browser retry could send a message twice (honest 503/424 statuses plus a shared
idempotency ledger); one stalled delivery request blocked every later alert (per-attempt deadline,
body included); video-search merged a phone and a knife event of one person; mandatory model loads
and microphone starts could outlive a stop; RTSP reconnects leaked a video listener; mobile could
show camera A under camera B after a reload and orphan a gateway view. Also fixed in Wi-Fi: the
camera blind-spot hint vanished while the engine held presence, and a board that came online after
the page loaded was never offered.

Verified locally: 1,139 web tests, typecheck (web and mobile), ESLint, secret and model gates, Next
production build, HTTP smoke (9 checks), and a local end-to-end run of the production build with a
fake 0.6.0 board posting 4 minutes of the recorded office CSI over HTTP.

## Owner-directed knife trial: S3 model soup (2026-10-16, evening)

The owner asked to put the averaged knife model S3 on the web to try it, without a fresh holdout. S3 is the
equal-weight average of the v4 student and its plan-B fine-tune (same YOLO11s512 architecture, same runtime cost,
isolated WASM worker unchanged), shipped at threshold 0.35 under a new cache version. **This is a trial, not a
qualified release.** Evidence is development-only on the reused VAL split: at 0.35, 244/263 knife images found
with 18/1197 negative images boxed (v4: 230/263, 18/1197); under the pre-registered threshold rule it scored
246/263 with 20/1197 and did not qualify. Plans A (227/19) and B (240/19) did not qualify either. Accuracy on the
owner's camera is unmeasured; a recording from that camera is the way to confirm or roll back. Rollback: restore
public/models/knife/model.onnx and the knife sha256/bytes in public/models/manifest.json from commit e31e876 and
bump MODEL_ASSET_VERSION. Details: COLLAB-CLAUDE-CODEX.md (21:53 pre-registration and results), knife_v5/soups/.

## Recognition evidence work (2026-10-16 evening)

The S3 owner trial also uses a 2500ms knife miss grace (previously1000ms),
reviewed jointly after one selected UGREEN webcam recording showed clustered
misses with horizontal blades/backlight. This stabilizes an existing run; it
does not improve per-frame model recall. Unknown intervals earn no confirmation
time; the1200ms observed-positive requirement and stale/unusable/discontinuity/
quality resets remain. On fresh evaluations the existing2500ms track-forget
limit caps retention since the last positive; the alert may persist after the
knife is put down until the next evaluation. A real put-down tail was not in
the selected clip. Claude's preliminary40%→70% replay summary is not independently
reproduced from the rounded score file and is not a release accuracy claim.
Codex's explicit cadence/phase sensitivity replay supports only a modest
stability improvement in this selected sequence; exact timestamps, associations,
unrounded scores and independent annotations are still needed. No new inference
or consumed TEST replay was used for this grace review.
The review also found and fixed a lifecycle regression: knife incidents now
survive with the live hold run during grace, so the same knife returning within
2500ms does not open a duplicate event after the shorter2000ms incident clear
timeout. A regression test fails before the fix, preserves the original
openedAt through the bridge, and verifies expiry and a newly confirmed run.

The owner delegated technical decisions and joint Codex/Claude review. The
shipped S3 trial is recorded above; the previous v4 SHA8dc1f5...ab9a33e at0.35
remains the fixed comparison baseline. Its consumed TEST remains **NOT_QUALIFIED**. A/B and S1/S2/S3 did not win their original
registered replacement rule. The camera/runtime and assumption-label fixes
through e31e876 are already deployed.

A separate, explicitly exploratory replay at fixed0.35 now preserves decoded
predictions for independent IoU rematching: v4 finds230/263, S3 finds244/263;
both raise boxes on18/1197 negative VAL images. Rematching agrees with the
frozen evaluator. Repeated VAL is development, not a new TEST or camera proof.
The candidate S3 SHA9ed7faf9...0462f03 needs a new admitted blind challenge and
browser verification before a qualified model release. The separate owner trial
does not change this research requirement. Its default WASM browser smoke now
passes on the staged public clip:19 scans, P50/P95434/670ms, zero stale frames,
errors or restarts, and knife-holder danger at5.533s. This is runtime/alert
evidence, not independent accuracy or external notification delivery.
A source-only audit found63
public-camera originals with no SHA/dHash<=2 overlap against8095 old metadata
records (including mirrored checks), but only one scene and no verified
negatives; this source is not admitted for qualification.

`training/knife_prediction_evidence.py` and its regression tests add strict,
create-once evidence storage and independent rematching; see
`docs/knife-prediction-evidence.md`. These tools do not enter the dashboard's
runtime or authorize promotion. Raw exploratory evidence and its frozen plan
are retained locally under `../runs/codex-pair-development-replay-20261016/`;
the plan SHA is c992dc83bb58ce5e844a333d39136c36ebb6407ac6f43339f50ceb277bf27345.

## Earlier owner-directed v4 interim update (2026-10-16)

This section records the earlier v4 release; the S3 trial above is current.

The owner explicitly requested merging the latest version into main now and
continuing Claude's false-positive improvements later. This supersedes the
earlier no-promotion decision for this interim release; it does not change the
research result or its **NOT_QUALIFIED** status. The current knife asset is the
frozen YOLO11s512 student SHA8dc1f5...ab9a33e at0.35,38MB, with a new cache
version. The default detector remains an isolated WASM worker. Authentication,
database fail-closed behavior,1500ms freshness and scan confirmation remain in
place. The phone-verifier and person-containment0.95 branches are also merged.

The knife TEST finds419/461 (90.89%), video180/188 (95.74%), false22/970 (2.27%).
The registered false-image cap19/970 fails. No threshold retune or TEST rerun
was used for this release; company-camera accuracy remains unmeasured. See
`reports/knife-v4/README.md` and its unchanged receipts for evidence and the
owner exception. V5 is separate development work, not part of this main update.
Local full web tests1071 and Next production build pass. Python capture's
regression fixture was updated from the old0.30 box to0.40 so it still tests
the shipped threshold against legacy0.45; all228 Python tests and63subtests pass.
Default-WASM browser verification and remote CI are recorded with the release.
The default WASM verification now passes:18 accepted scans, P50/P95444/551ms,
zero stale frames/errors/restarts, danger at5.433s in the public clip. The local
diagnostic fixes late dependency-optimizer reload and uses SHA-versioned URLs
to avoid old model cache entries; failed initializations remain incident records.

The sections below preserve the history before the owner's interim decision.

## Home-workstation knife work in progress (2026-10-15)

The owner asked Codex and Claude to continue until knife alerts work and knife
recognition exceeds 80% on labelled evidence. Image recall and a local alert
are now demonstrated; the registered research qualification still fails its
false-image cap, so production promotion remains blocked.
Coordination and the live GPU owner are recorded in `../COLLAB-CLAUDE-CODEX.md`.
Latest verified state at11:00 on2026-10-16: the clean-initialized dc56 teacher
and its b451 student have completed training successfully. The frozen student's
official VAL v4 selects threshold0.35 by the registered false-positive cap:
230/263 positive images found (87.45%),18/1197 negative images with boxes (1.50%).
The CLI peer independently audited the saved VAL evidence and both peers
confirmed TEST. The single locked TEST `test-20261016T102851-6a44a0ce`
completed: student419/461 positive images found (90.89%), named video180/188
(95.74%), negative22/970 (2.27%). Box precision/recall86.84%/89.38%.
Both recall gates pass; the <=2% false-image cap fails (maximum19/970).
Status is **NOT_QUALIFIED**, not a production release. Do not rerun or tune
threshold/checkpoint on this consumed TEST. Receipt SHA is
`fc654308e758e769574f3b191b4fb7a30d838f032ecb518724374fa518c742a2`.
Independent app matching on saved evidence and1431 image/label byte hashes
reproduces all counts, including429TP/65FP/51FN boxes, with no model rerun.
Older paragraphs below preserve development history and previous queue states.
The87.45% is validation. The exact student SHA8dc1f5...ab9a33e at0.35 also
emits a real local browser knife-holder danger at4.933s in the public staged
clip, hold1300ms, confidence0.7422. Live mainCOCO and a private AMD one-model
worker produce16 accepted scans atP50/P95193/239ms, zero errors/restarts;
one cold1683ms scan is rejected as stale (17raw scans,138frame observations).
Accepted-only timing does not include that cold scan. This is development
video evidence, not company CCTV accuracy or external notification delivery.
The owner's short report and exact candidate are saved in the task outputs;
see `reports/home-knife-v4-20261016.md`. V5 source preparation is being reviewed
to reduce false images; no new training/TEST or promotion has been launched.
The recovered public corpus is a new reconstruction from upstream, not the
company workstation's exact data/knife-v2 ancestry bundle. No new Imou capture
or production model change has been made.

Claude's completed full-corpus YOLO11s candidate uses a lower learning rate
(1e-4) and zero rotation. On 1,148 development VAL images at threshold 0.20,
knife images found increase from 319/610 (52.3%) to 408/610 (66.9%); negative
images with false knives decrease from 15/538 (2.8%) to 3/538 (0.56%). Candidate
box precision/recall are 86.5%/64.6%. Its 512px ONNX SHA is
`69fded5ae82afb00096d50ddb46918ce1eb357d933f9ce9e5a978151990dcba4`.
These are VAL results, not a passing TEST or camera-alert accuracy. The legacy
gate is DATA_GAP because VAL lacks positive lab images. Exporting these same
weights at 640px finds 417/610 (68.4%), with 5/538 negative alarms (0.93%).
The subsequent 640px fine-tune and hard-group oversampling did not improve that
operating point. Fixed four-corner tiling on all VAL finds 70.7% but raises
negative alarms to 6.3%, so it is rejected. TEST remains unopened for these
candidates. Claude has completed a YOLO11m run with 696 additional Open Images
TRAIN positives. Full VAL at 0.20 finds 463/610 (75.9%) at 512px, with 7/538
negative alarms (1.30%); 640px finds 448/610 (73.4%) at the same false rate.
At the diagnostic 0.10 threshold, 640px finds 485/610 (79.5%) but alarms on
18/538 negatives (3.35%), exceeding the production reference. None passes the
requested >80% criterion individually. The fixed full-frame combination
M512@0.20+S640@0.20 finds497/610 (81.48%) on VAL with10/538 negative alarms
(1.86%). Its box precision/recall are84.72%/78.83%, a different metric.
The original guard finds no TEST group/byte/copy overlap with actual M4913
and S4217 fine-tuning ancestors plus VAL. The single locked TEST FAILED:
585/955 positive images found (61.26%), negative13/187 (6.95%), box
precision66.56%/recall59.66%. Its web knife-10 group is311/653, versus
DefenseKnifeAttack125/130 and RusoClases31/36. The original cohort, labels,
failed result and lock remain preserved; no TEST threshold sweep is allowed.
This TEST is now consumed for development; subsequent final proof needs an
explicitly frozen new protocol and model initialization without heldout ancestry.
One low-complexity
VAL-negative dHash collision with distinct product-phone photos is retained
and flagged, and positive lab VAL is still missing.

The ensemble has an explicitly opt-in AMD WebGPU worker in its own ORT realm,
separate from primary COCO. Both model hashes are verified. The shipped
dashboard still uses its existing WASM worker and manifest. The local tool
`scripts/knife-browser-diagnostic/server.mjs` runs live COCO at most2Hz,
expires its observations after1000ms, and uses the real knife client,
decoder, two-of-three confirmation and decision helpers. An initial
prototype with live COCO produced a knife-holder alert at7.767s with
scan P50/P95613/775ms. The integrated repository worker subsequently produced
a danger alert at8.567s, hold1233ms, confidence0.747,14 accepted scans,
P50/P95775/916ms, zero errors/restarts. Confidence is not recognition rate.
These are small-sample staged-video measurements, not a camera
accuracy or external-delivery benchmark. `docs/knife-ensemble-experiment.md`
documents reproducible local use and the exact two weights.

The subsequent distilled YOLO11s finds430/610 (70.5%) at512px and439/610
(72.0%) at640px on the old development VAL; neither proves the >80% goal.
Matched isolated WASM2-thread timings (5 warmups,30 measurements/model) are
P50/P95187/206ms for v2,472/511ms for distilled512 and743/878ms for distilled640.
A recorded-COCO hybrid worker run emits an alert with distilled512; per-scan
P95 is956ms when multiple ROIs are allowed. The ROI budget now uses observed
P95 region cost rather than only its median, preserving the1500ms evidence
deadline. Forty targeted tests and1051 web tests, typecheck,lint and Next build
pass. With live main COCO and the real WASM worker, distilled512 returns
13 accepted scans atP50/P95472/497ms, zero stale/errors/restarts, and emits
a danger event at6.967s. Distilled640 returns13 scans at727/797ms but no
event in that run. rVFC provides only13/14 samples over13.77s despite visible
pages; COCO's1000ms expiry clears people in some callback gaps. Different
sample phases and this throttling prevent an alert-recall comparison or
sustained-camera claim. Raw isolated cost does not prove full-pipeline speed.
Automatic Vite reruns during source edits
are invalidated and archived; diagnostic servers now disable HMR and reject
receipts when their recorded runtime source hashes change.

A disclosed second protocol, revised before fitting after source review, is in
`../data/datasets/yolo-knife-reviewed-quarantine-v4-20261015`: TRAIN5204 (2996 positive),
VAL1460 (263 positive), TEST1431 (461 positive). Original exposed VAL/TEST
become development/TRAIN; metadata-selected groups from original TRAIN are
reserved before fitting a new model. This is reuse of the existing corpus,
not an externally fresh dataset. The original61.26% failed TEST stays archived.
SHA/group/dHash copy guards are clean and all8095 active image/label hashes pass
preflight. Existing fine-tuned teachers/students are ineligible because they
saw the new reserve. The proposed next teacher starts from the original
80-class COCO YOLO11m checkpoint, with no existing knife warm start.
Its exact planSHA is
`dc56c9db945faf1afe6353f434de8268f112757c22ddf99cad01a0b79bad72be`.
The prior b9da, f9c5 and4103 plans are withdrawn before training and blocked by the
runner. `../NEXT_KNIFE_PLAN.json` is the current queue pointer. Two exact-SHA
TRAIN examples inherit the repository's existing annotation quarantine
(fork boxes labelled knife; three knives with one partial blade label).
VAL/TEST membership, pixels and labels are untouched; original assets remain.
Numbered web groups are100-image proxies; hash cleanliness alone is not proof
of different recordings. Source-scene review conservatively co-groups a shared
gym context and adds68 development frames from three distinct named videos,
moving16 suspect VAL frames to TRAIN. Future TEST1431 membership and every
image/label hash stay exact. Complete recording/photographer identities remain
unavailable, so no camera-independent claim is made. Qualification separately
requires >80% on the188-frame heldout named-video slice; stock/lab aggregate
must not conceal video failure.
An original COCO80 M baseline (exact class43 Gather, no knife fine-tuning)
finds78/263 (29.66%) on reviewed VAL and10/68 development-video positives,
with9/1197 negative alarms. This is a starting baseline, not a trained knife
candidate or a new TEST result. The second reserve remains unscored.
Cross-confirmation and GPU scheduling with Claude are pending; no new reserve
inference or production activation has occurred.

Before training, CPU numerical checks found an initialization incompatibility:
Ultralytics8.4.92 rebuilds SPPF.cv1.act asIdentity while the original COCO M
checkpoint usesSiLU. Tensor transfer alone cannot preserve this parameter-free
activation. The project-local CheckpointCompatibleKnifeTrainer now preserves
the source activation without changing installed packages or active GPU jobs.
Original80-class-to-knife parity is exact on3random and3TRAIN inputs (bbox and
score maximum error0.0; optimizer steps0). The frozen dc56 plan pins this
helper, runtime versions and a before-optimizer startup assertion. DATA v4
and every VAL/TEST hash remain unchanged. Full Python validation passes228
tests plus63subtests. This is an initialization fix, not measured accuracy gain.

Claude's subsequent COCO-augmented distilled student finds450/610 (73.8%)
on old development VAL at640px with11/538 negative alarms (2.04%);512px
finds431/610 (70.7%) with9/538 (1.67%). It remains below the goal and is
ineligible for the new reserve because its teacher saw those groups. Claude
currently owns CUDA for an old-teacher COCO fine-tune; no competing CUDA run
has been started. Source-frozen live-COCO browser measurement returns13 accepted
scans/model with zero stale/errors/restarts. Distilled-COCO512 scanP50/P95 is
458/494ms and emits a knife-holder danger at6.367s;640 is714/763ms and emits at
7.767s. The visible unfocused panel samples around1Hz over13.77s, so these are
development-fixture timings and events, not camera coverage or accuracy proof.

A 13.77s public staged knife demonstration exercises the actual browser knife
client/worker, ROI planner and decision helpers with recorded COCO people and
phones. Production-v2 and YOLO11s-640 both produce knife-holder events; this is
a hybrid development fixture, not full camera accuracy or independent TEST.
On this short isolated-browser fixture, YOLO11s-640 scan P95 is 1,360ms versus
production-v2 560ms; these are small-sample observations, not a runtime release
gate. Initial YOLO11m-512 replies under concurrent validation load are too old
to use. Native ORT cost and real WASM latency are kept separate.

That runtime check exposed a region-budget recovery bug: late current-camera
scans were discarded before their per-run cost could be learned, leaving the
default two-region scan stuck above the freshness deadline. The client now uses
valid current-generation timing to reduce the next region budget while still
rejecting every stale detection. Old-camera timings cannot affect the active
budget. The 1,500ms result-age limit is unchanged; 59 relevant worker/replay
tests and 1,046 web tests, typecheck and scoped lint pass. Subject-specific
replay scoring also retains the actual alert frame when subsequent repeated
reads share its frame id. Further runtime comparison is ongoing.

Replay previously bypassed the dashboard's two-of-three knife-scan confirmation.
It now runs that helper, worker result freshness/generation checks, confirmed
knife/phone filtering and optional recorded hand evidence. The CLI preserves
bad-frame quality and refuses to certify a measured knife-alert benchmark when
worker scan identities/times were not recorded. Targeted replay/CLI tests pass;
`docs/knife-alert-replay.md` states the contract and its limits. These evaluator
changes do not themselves improve or establish camera accuracy.

KIT Bimanual was downloaded from the publisher with verified archive SHA-256:
5,413 labelled images, 1,102 with knives, split by recording day. Image terms
allow scientific use only; it is a research corpus, not production training or
promotion evidence. Model/checkpoint/media artifacts remain outside Git.

## Public-image sliced inference experiment (2026-10-14)

Real Claude Code and Codex independently rescored native VAL: knife-v2 finds
357/787 positives; retaining it and adding COCO knife class 43 at 0.20 finds
455/787, with false knives on 17 -> 21/506 negative images. These are development
figures, not new TEST or camera accuracy. The exact-count calibration at COCO
0.90 discarded substantial recall; the new experiment explicitly permits the
documented one-point research false-rate budget and measures four overlapping
60% corner crops. Full VAL selected tile confidence 0.45: 464/787 positives,
22/506 negative alarms. One fresh COCO TEST (117 positives / 400 negatives)
found 4 -> 63 positives but increased negative alarms 23 -> 42; the fixed
full-frame arm found 60 with 37 negative alarms. Both exceed the one-point
false-rate budget, are NOT_QUALIFIED, and are not promoted. Two saved local-image
review profiles require explicit `--research` and enable no alerts. Tiny-box
recall is still only 12/101 on fresh TEST; camera accuracy remains unverified.
Results: `reports/knife-sliced-results-20261014.md`; CLI/provenance guards:
`docs/offline-knife-sliced.md`. No new model was trained in this inference
experiment. A new Zenodo source has unverified global class mapping and possible
cross-split filename families; it has not been trained or scored. Production
is unchanged.

## Public-data knife training resumed (2026-10-12)

The owner explicitly resumed training from public internet/Git data, with real
Claude Code collaboration, without further Imou capture or a VPS prerequisite.
The bounded CPU pipeline and commands are in `docs/public-knife-training.md`;
source audit: `reports/public-knife-data-audit-20261012.md`.

Two pilot runs have completed: official YOLO11n (four epochs) and a frozen-backbone
knife-v2 warm start (eight epochs). On the same 240-image validation pilot, they
found 31/120 and 44/120 positive images respectively versus knife-v2's 47/120,
with two false-positive negative images each at validation-selected thresholds.
These are development VAL results, not TEST or camera accuracy. Neither is
promoted. Claude found a crop/sliver-label bug and an inherited fork annotation;
both are corrected. The clean eight-epoch experiment completed on 2026-10-13
after resuming its own saved optimizer from epoch five. Full native VAL found
330/787 positives at matched-false-rate threshold 0.25 versus knife-v2 357/787
at 0.20; web recall decreased 54.5% -> 49.7%. At 0.20 the candidate also lost
recall and raised more false alarms. It is rejected and TEST remains unused.
Results: `reports/public-knife-training-results-20261013.md`. A subsequent offline
ensemble retains knife-v2 at 0.20 and adds the shipped COCO YOLO26s knife class 43
at VAL-locked 0.90. One native TEST found 287 -> 298/690 positive images (41.6% ->
43.2%); negative-image false alarms 25 -> 26/472 (5.3% -> 5.5%). Lab 56/57 unchanged,
web 160 -> 162/447, Open Images 39 -> 45/62. The preregistered non-regression research
bar passes; the unchanged legacy standalone gate is NOT_BETTER because lab did
not strictly improve. No automatic production promotion occurs.
`training/detect_knife_ensemble.py` now runs local images without a camera or
alerts, with `training/knife_ensemble_profile.json`. Commands:
`docs/offline-knife-ensemble.md`; results: `reports/knife-ensemble-results-20261013.md`.
Camera accuracy remains unverified.

Actual training images and warm-start ancestry are included in leakage audits.
All 305 missing ancestry dHashes were computed from SHA-verified public source
images; 26 originals were recovered from Open Images. One changed VAL image was
recovered from upstream GitHub with the exact original SHA. Source datasets are
unchanged. The complete evaluation bundle has 1,293 native VAL / 1,162 native
TEST images, 899 actual derived TRAIN images and 4,222 base training records.
The original VAL has no positive lab slice; its full promotion gate correctly
returns `DATA_GAP`. Production continues to ship knife-v2 at threshold 0.20.

## YOLO26s for people and phones; hand joints decide "held"; knife-on-phone guard removed (2026-10-12, afternoon)

Full numbers: `reports/coco-detector-yolo26s-20261012.md`. Free changes, no per-call cost:

- **Shared COCO detector YOLO26n → YOLO26s**, same tensor, thresholds person 0.35 / phone 0.45
  (matched false rates). COCO people 63.8% → 71.2%, COCO phones 35.5% → 47.0%, phone boxes on
  OD-WeaponDetection frames holding another object 35.8% → 20.6% (held phones found 85.9% → 82.8%).
  POLAR posture: sitting found 74.5% → 77.4%, standing read as sitting 8.0% → 7.6%.
  WebGPU on this PC: 55 → 109 ms per frame; 38 MB download instead of 10 MB.
- **Hand joints from the pose worker decide "held"** (`lib/ai/hand-evidence.ts`): office
  hand-labelled knives counted as held 34 → 55 of 91; phones unchanged on Sohas.
- **Correction to the morning entry below.** The four "ngồi cầm điện thoại" alert images checked
  (08:57-08:58 ICT) show knife blades that YOLO26n called phones, not phones that knife-v2 called
  knives. The `dropKnivesOnPhones` guard from 2bfb27a (refined in 27e60fe to match the knife
  scan's exact frame) could therefore drop real knives and is removed; YOLO26s still boxed a held
  blade as a phone >= 0.45 in 2 of 396 office frames. The reverse rule replaces it: a phone box
  mostly covered by a confirmed knife is dropped (`dropPhonesOnKnives`). `app/knife-phone-evidence.ts`
  is no longer called from the page; the funnel's `phone-suppressed` state cannot occur now. The
  ceiling fix stays.
- Measured and not shipped: scanning person crops for phones (+4.6 points on small COCO phones,
  slightly worse on close-ups, ~110 ms per crop with YOLO26s).
- Knife fine-tunes on the office frames (`knife-cam-v1`/`v2`, round 3 stopped): v1 found 86% of
  held-out office knife frames against knife-v2's 38% but doubled public false knives (5.3% →
  11.2%); v2 kept public numbers (42.0% / 6.8%) and lost the camera (26%). Neither shipped;
  production keeps knife-v2. 91 labelled frames from one morning are too few; data stays in
  `Downloads/du-an-data/` (labels, held-out session C truth, runs).

Still unmeasured: phone recall on the office camera (only three real phone frames were captured,
and neither model boxes the phone in them).

## MMAction2 / PySKL action candidate integration (2026-10-12)

The requested repositories are integrated through a local offline action path:
video -> shipped COCO person detector -> Roboflow ByteTrack -> per-person
MediaPipe Full -> COCO17 tracked clips -> MMAction2 STGCN++ -> review-only report.
PySKL explicitly declares itself unmaintained, so its STGCN++ implementation in
MMAction2 is used instead of installing a second legacy framework.

- `training/extract_action_pose.py` decodes dense source frames, tracks people,
  extracts individual poses and preserves source coordinates/timestamps. Tight
  person rectangles are padded to squares; ambiguous neighbour poses are rejected.
  Expected participants cannot silently disappear when pose fails.
- `training/action_pose_bridge.py` converts MediaPipe33 to COCO17 and preserves
  visibility-as-score provenance. Sparse/irregular clips, missing poses and
  untracked multi-person data are rejected. Legacy single-person extraction
  requires an explicit reviewed-single-person declaration.
- `training/mmaction_candidate.py` uses the real published 60-class NTU60 joint
  checkpoint, pinned by SHA-256, and safe `torch.load(weights_only=True)` with
  strict state-dictionary loading. Standard MMAction2 APIs work from editable
  upstream v1.2.0 source; the PyPI wheel's missing DRN namespace is not stubbed
  in this integration. Runtime is isolated; no global package changes.
- The candidate profile/label map/license are in `training/action_candidates/`.
  Checkpoints/media/pose payloads stay outside Git. Installation and commands:
  `docs/action-recognition-candidates.md` and `training/requirements-actions.txt`.

Real integration smoke on a continuous prefix of the upstream laboratory hugging
demo: 66 source frames at 30 Hz from decoder presentation timestamps, both tracker
IDs retained, pose coverage 64/66 and 65/66 frames. The full 72-frame demo contains
a 200 ms discontinuity and fails the irregular-cadence gate; nominal header FPS
is not used to fabricate timestamps. The top action was `hugging other person`
(model score 0.9864). Extraction took 16.40 s for a 2.17 s timestamp span on this
workstation; one-clip STGCN++ inference took 212 ms.
These are compatibility/timing observations, **not Imou accuracy**
or a realtime throughput claim. The public benchmark uses ten clips; this
candidate uses one. A closed-set classifier cannot establish an unknown action.

The dashboard/alerts/knife model are unchanged. The current 1 Hz posture loop is
too sparse for the candidate's dense-input gate. Every candidate output keeps
`alerts_enabled=false`, `production_behavior=null`, `review_required=true` and
`camera_accuracy_verified=false`. NTU combines punching/slapping into one class,
and has no dedicated knife, running or fighting class. Camera-specific action
evaluation and adequate live throughput are still required before activation.

Verified locally: 1,020 web tests, 179 Python tests (33 subtests), typecheck,
full ESLint/Ruff, model integrity, staged-file secret gate, Next production build
and isolated HTTP smoke (9 checks). An initial concurrent run failed the unchanged
web performance-ratio test; the isolated benchmark and full serial suite passed.
No timing threshold was changed. Claude Code performed the runtime probe and code
review; its expected-track-ID finding was fixed and covered by a regression test.

## Frame-matched phone filtering and knife diagnostics (2026-10-12)

Codex reviewed Claude Code's camera findings and the `2bfb27a` guards, integrated
the native review capture/confidence fix, and directed a Claude Code task to fix
the phone evidence used for knife suppression. The previous window combined
phones seen before and after the frame scored by the asynchronous knife worker.

- `app/knife-phone-evidence.ts` records phone batches with capture time and camera
  generation. A knife scan uses only the batch from its exact frame. Missing,
  expired or differently stamped batches do not suppress a candidate. Resets and
  clock rewinds clear old evidence; retention uses the worker's 1.5-second limit.
- The Dao row distinguishes no model candidate from candidates removed by the
  phone-conflict heuristic, with a counter updated once per worker frame ID.
  Surviving candidates still pass scan confirmation, association and hold time.
- The score/overlap heuristic itself is unchanged. Confidence values from two
  models are not calibrated probabilities, so phone suppression still carries a
  false-negative tradeoff which needs labelled camera evaluation. This change is
  a frame-alignment/diagnostic fix, not a measured increase in knife recall.

Verified locally: 1,020 web tests, 155 Python tests (14 subtests), typecheck,
full ESLint/Ruff, model integrity, secret gate, Next production build and isolated
HTTP smoke (9 checks). An initial concurrent run failed the existing performance
ratio test; the unchanged benchmark passed in isolation and the full suite passed
after the other validation processes finished. No test threshold was loosened.

## Office camera, first real look: knife-v2 fails both ways; two guards shipped (2026-10-12)

The owner reported phone alerts missing while holding a phone. Read from production (owner logged
in the debugging browser) and from 155 clean frames captured off the live SD stream (640x480, desk
level, 09:06-09:09 ICT) with a hidden player, no detection loop, so no extra alerts were sent:

- **Every "Dao" box in today's alert images sat on a held phone** that COCO had also boxed; each
  raised a danger alert, and the decision headline (knife before phone) then showed "cầm dao"
  instead of the phone, which is how a working phone alert read as missing. Phone alerts were
  being written all along (16 between 08:28 and 08:58).
- **A ceiling seam just over a seated man's head** scored up to 0.58, always at the same pixels, and
  counted as held: the knife reach region allowed 15% above the person box.
- **knife-v2 found none of the real knives** in those frames: a large blade held upright near the
  camera, held at chest height, or lying on the desk. COCO called the held blade a phone (0.34-0.49).
  All 64 knife candidates >= 0.20 in the 155 frames were false.

Shipped (2bfb27a): a knife box mostly covered (>= 50% of the smaller box) by a phone box from the
last 1.5 s that scores at least as high is dropped (`dropKnivesOnPhones`); a knife the knife model is
surer of survives, because COCO also calls real blades phones. The knife centre must be inside the
person box vertically to count as held. On the 155 frames, held false knives fall from 21 to 8; the
8 left are mostly the same ceiling spot where a person box reaches above it. These are guards, not a
fix: **knife detection on this camera needs retraining on its own frames** (held knives as positives,
ceiling and phones as negatives). The frames, today's alert images and per-frame scores are kept
outside the repo in `Downloads/du-an-data/office-camera-2026-10-12/` (not labelled yet).

Also 2026-10-12 (f5702fe): `IMOU_STREAM_QUALITY=hd` now falls back to SD in place on the first fatal
media error (an H.265 main stream), and `/api/imou/live?quality=sd` keeps that page on SD. HD itself
is still off: setting the Vercel variable was refused by this session's permission classifier and is
left to the owner.

## Imou camera back online; live view verified on production (2026-10-12)

The owner reported the camera restored. Production was already on 547f269 (health ok, Turso ok, CI
green), so nothing was redeployed. Read from Vercel request logs while the owner's dashboard ran
Imou live view, 08:08-08:21 ICT:

- `/api/imou/live` 200 at start and again every ~4 minutes (08:12, 08:16, 08:20): the ticket
  refresh swapped sources without a break.
- 745 `/api/imou/media` requests, all 200, a steady ~60 a minute; no 502, no "playlist has no
  segments" warning, no error-level log. The only gaps (9-10 s) were in the first minute, while the
  COCO, knife and pose models loaded.
- So the hls.js file pinned by SRI does play the real Imou stream under the production CSP/COEP
  (the 2026-10-09 open item).
- The detection loop ran on the camera: four alerts plus their video events were written between
  08:17 and 08:20, none of them a Telegram danger notify. Their kinds were not read (no database
  access from here), so nothing about recognition accuracy on this camera is claimed.

Not measurable on the Hobby plan: Vercel metrics and billing need Observability Plus, so the proxy's
transfer per hour of viewing is unknown. Every playlist and segment passes through a function
(~3,600 invocations per viewing hour); watch the usage page if the dashboard is left open for days.

## Imou review capture and evaluation confidence (2026-10-12)

Codex and Claude Code started in the same `main` checkout at `547f269` and
integrated the concurrent HD-to-SD fallback change from `f5702fe`.
Claude implemented the web capture; Codex reviewed it, requested regression
coverage for the actual draw/encode operation and fixed the Python capture.

- **Review images keep native video pixels.** The download button draws directly
  from the current video, on click, into a new canvas at `videoWidth` x
  `videoHeight`. It no longer exports the 960px scoring canvas or reuses the
  knife worker's potentially older source canvas. The filename carries dimensions
  and the capture's own timestamp; the operator notice carries media time. A
  stale/paused/unready video is refused, and draw/encode failures (including
  `data:,`) do not produce a bogus download. A fresh canvas avoids preserving a
  prior source's taint across captures.
- **Golden-set knife capture uses the manifest threshold.**
  `training/capture_predictions.py` defaults to the shipped knife threshold
  (0.20), with explicit `--confidence` and `--model-manifest` overrides. Invalid
  defaults stop capture instead of silently reverting to knife-v1's 0.45.
  Documentation explains that a capture floor above a later sweep threshold
  irreversibly drops boxes, and that Python box capture does not reproduce
  browser crops, confirmation, association or alert timing.
- Next data/evaluation procedure: `docs/imou-knife-data.md`. Known missed frames
  are a debug/regression set; final evaluation needs separate recording sessions.

Verified locally after integrating `f5702fe`: 1,006 web tests, 155 Python tests
(14 subtests), typecheck,
full ESLint, Ruff, model integrity and secret gates, Next production build,
and isolated HTTP E2E smoke (9 checks). In the in-app browser, the final capture
helper drew synthetic video into real canvas JPEGs which decoded at exactly
1920x1080 and 2560x1440 with the expected capture/media times. These are capture
tests, **not a live Imou recognition test**.

No training run or model/threshold replacement in these changes.
knife-v2 remains the published detector; better camera accuracy remains
unmeasured until reviewed Imou footage and a candidate are evaluated.

## Telegram limit shared across instances; remaining items (2026-10-09)

- `/api/alerts/notify` counts its 20-per-minute Telegram budget in the shared database
  (`lib/http/shared-rate-limit.ts`, one atomic upsert), not per serverless instance; a test shows two
  connections to one database share the budget. If the table is unreachable it falls back to the old
  per-process count rather than dropping a confirmed alert. `scripts/doctor-turso.ts` migrates it.
- Left per-instance on purpose: the Wi-Fi ingest auth-failure limiter. Device tokens are 256-bit, so
  it only bounds load, and a shared count would add a round trip to every board post.
- hls.js with SRI loads under the production origin's CSP/COEP (and a wrong hash is refused); the Imou
  stream itself was not played: no production session here, and logging in needs the owner's password.
- Firmware 0.6.1 is still unflashed: no board on USB, and the local toolchain is blocked (see below).

## ESP32-C6 firmware 0.6.1 (2026-10-09, not flashed)

- Pairing race fixed: a serial `pair`/`unpair` rewrote the uplink URL, device id and token while the
  uplink task could be reading them mid-post. Writers hold `uplinkLock`; the task posts from a
  snapshot taken under it.
- While no dashboard watches, `csi_features` lines are no longer queued for the uplink (the task
  discarded them; 5 lines/s, two 480-byte copies each once the queue was full).
- Sketch compiler warnings cleared (a `%u` given `uint32_t`, `++` on a volatile in the raw debug path).
- New `.github/workflows/firmware.yml` compiles the sketch with ESP32 core 3.3.12, release and debug
  streams, on every firmware change and fails on any sketch warning: 1,216,340 bytes (61% of the
  1.9 MB app partition), 85,892 bytes of globals.
- `firmware/esp32-c6-wifi-sensing` (ESP-IDF 0.1.0, legacy CSI only) is marked superseded.

**Not flashed, not run on the board**: no board was on USB, and this PC's application control policy
now blocks the toolchain's `cc1plus.exe`, so the sketch cannot be built here at all (CI builds it).
The deployed board still runs 0.6.0 until it is reflashed with the owner's `wifi_secrets.h`
(pairing in NVS survives a normal upload).

## Python and training code pass (2026-10-09)

Code only: no training run, no model, threshold or manifest change.

- `training/evaluate_knife_candidates.py` now scores `at_production_threshold` at the knife threshold
  in `public/models/manifest.json` (0.20) instead of knife-v1's fixed 0.45, writes it into the report
  as `production_threshold`, and takes `--production-threshold 0.45` to reproduce an old report. The
  2026-10-07 trap ("read 0.20 from the sweep") is gone. Rerun of the shipped knife-v2 on the knife-v3
  test split: 287/690 (41.6%) found, 25/472 (5.3%) negatives with a false knife, as recorded.
- `training/train_temporal_classifier.py` refuses (NOT TRAINED) when a sample id is in more than one
  split; it used to train and report accuracy on leaked splits.
- ruff (`ruff.toml`: F, E9, PLE, B905) runs in the python CI job; findings cleared (unused imports
  and variables, `zip(..., strict=True)` wherever two lists must pair one to one, `pairwise`).
- Near-duplicate grouping and copy removal take ~1-1.5 s on the 8,668-record v3 manifest: not a
  bottleneck, left as is.

149 Python tests pass. Locally, `python -m unittest tests/...` fails on this PC only because a stray
`tests` package in the global site-packages shadows the repo's `tests/`; pytest and CI are unaffected.

## Desktop and mobile optimisation (2026-10-09)

- *HEVC re-encode capped at 1920 px, 8-bit 4:2:0* (desktop MSE stream and mobile HLS share one
  argument list, `TRANSCODE_VIDEO_ARGS` in `electron/rtsp.ts`). From 4K 10-bit HEVC the old output
  was 4K H.264 High 10 at ~50 Mbps (over the renderer's 8 MB queue on any stall; no iOS decoder):
  now Constrained Baseline 1080p, ~9.4 Mbps, FFmpeg time for 8 s of video ~5.2 -> ~2.7 s. Chrome 154
  did play the High 10 file, so that is not claimed as a desktop playback failure. Selftest runs the
  bundled FFmpeg on a 4K 10-bit source.
- *One ONVIF session per PTZ move* (was two full handshakes plus a preset query before moving).
  Selftest with a fake ONVIF client pins the sequence; the old code fails it.
- *Mobile views closed when they leave the screen*: reconnecting or switching camera left FFmpeg
  views running until the gateway's 45 s reaper, so quick reconnects hit the four-view limit. Pure
  helpers moved to `mobile/gateway.ts` with the app's first unit tests, run in the mobile CI job.
- Web test discovery skips `node_modules`, `dist`, `release`.

Verified: Electron unit tests 53, build-config 8, compile and test typecheck, doctor, smoke,
selftest 12/12; mobile typecheck, unit tests, Android and iOS JS export. Not tested on a physical
camera, PTZ head or phone.

## Optimisation pass, second round (2026-10-09)

- *Tailwind compiler no longer shipped.* `next build` has no PostCSS config, so `@import 'tailwindcss'`
  bundled Tailwind's JavaScript compiler (533 KB, 133 KB gzip) into every page while the CSS carried
  no Tailwind output; nothing in the app uses Tailwind. CSS is byte-identical without the import.
  Initial JS: dashboard ~1.32 MB -> 759 KB (239 KB gzip), login ~1.1 MB -> 569 KB.
  `build:local-ui` (the old Flask dashboard) still uses the Tailwind packages.
- *Hidden panels lazy.* Video Search, Voice, AI review and Model Lab load only when their flag
  renders them (31 KB less).
- *Knife worker on two WASM threads* when the page is cross-origin isolated (it is: COOP/COEP) and
  has 8+ logical cores: 570-640 -> 176 ms per region, renderer CPU ~1.2 -> ~0.9 cores, main loop
  unchanged; four threads (115 ms) cost ~2 cores and slowed the main loop. Faster runs let one scan
  cover person crops and the whole frame. A lab knife image still scored 0.62 and raised the alert.
- *Wi-Fi sensing:* a dashboard poll is one Turso round trip (was two or three), a board post two
  (was three).
- *hls.js pinned by SRI* (sha384 of 1.6.15 `dist/hls.min.js`, same bytes as the npm tarball); a wrong
  hash is refused in Chrome under the app's CSP/COEP. Bundling the npm module was rejected: its ES
  build has no transmux worker. Not exercised on an Imou stream (camera offline).

## Optimisation and review pass (2026-10-09)

Two defects fixed:

- *Alert retries erased operator feedback.* `insertAlert` used `INSERT OR REPLACE`, which deletes the
  row first: a retried delivery (same idempotency id) wiped the operator's verdict, dropped the image
  when the retry had none and moved the alert to the top with a new `created_at`. Now an upsert.
- *Wi-Fi raise cap could ratchet.* A lowering refinement adopted a measured window without the
  calibration reference, so the next raise capped at 4x the *lowered* noise (raise, quieter stretch,
  louder floor reached 12x the calibration). Calibration now stores its reference and refinements
  carry it. espectre (120 recordings), BUET and the office replay (19/19 walks) score identically.

Detection loop, results unchanged: `decodeDetections` reads only the allowed classes (two decodes per
frame 5.3 -> 0.1 ms in Node; a randomized test pins equality with the old full scan, both layouts);
the model input tensor buffer is reused (no ~4.9 MB allocation per 640 px run, also in the knife
worker); evidence JPEGs are encoded lazily, only for frames that raise an event or are sampled, and
only while the frame canvas still holds that frame. The session HMAC key is cached per secret.

Measured and **not** shipped: disabling ORT thread-pool spinning. A Chrome trace showed three ORT
pool threads "100% busy", but OS CPU for the renderer was ~1.2 cores with or without the option
(the profiler counts threads blocked in `Atomics.wait`); WebGPU dashboard on the fake camera ran at
~5.8 FPS, inference p95 ~105 ms, main thread ~32% busy.

Verified locally: 981 web tests, 145 Python tests, `tsc`, lint, secret and model gates, `next build`,
E2E smoke (9 checks), and a browser run against `next start` with a fake camera (WebGPU loop, a dark
frame raised "camera bị che" with its 480x270 evidence image stored by the server). Mobile `npm audit`
reports 16 high advisories, all in Expo/Metro build tooling via `braces` and `node-forge`, which have
no patched release; web and Electron audits are clean at high.

## Shared COCO detector is now YOLO26n (2026-10-08)

Full numbers: `reports/coco-detector-yolo26n-20261008.md`. `public/models/coco/model.onnx` (people and
phones) moved from YOLOv8n to YOLO26n, same `[1,84,8400]` tensor, phone threshold 0.22 -> 0.25.
Dashboard pipeline: people found (COCO medium/large) 83.8% -> 84.9% with 27% fewer false person
boxes; phones held in OD-WeaponDetection frames 76.2% -> 85.9% (frames holding another object with a
phone box 32.3% -> 35.8%); COCO in-scene phones 38.2% -> 35.5% with fewer false boxes. POLAR posture:
standing read as sitting 9.0% -> 8.0%, sitting found 77.9% -> 74.5%. WebGPU p50 55 -> 46 ms, outputs
equal to CPU; ran in the dashboard on a local build. Not measured on the deployment camera (offline).
`training/evaluate_coco_candidates.py` reruns the comparison. Rollback steps are in the report.


## Wi-Fi sensing scored on public multi-room recordings; two engine changes (2026-10-08)

Full detail: `docs/WIFI_SENSING.md`, "Scored on public recordings". The engine had only ever been
measured in one office. `scripts/emulate-csi-reports.py` replays raw ESP32 CSI as firmware 0.6
reports and `scripts/score-wifi-csi-sessions.ts` scores it per board and room on the public espectre
dataset (GPL-3.0, local evaluation only; 120 recordings, 5 ESP32 chips incl. C6, 4 rooms). Findings:
motion is reliably separable from an empty room (AUC 0.98-0.99); a motionless person is not, by any
jitter, drift or breathing feature, from reports or raw 100 Hz CSI (AUC 0.43-0.63); only deviation
from the empty-room shape helps. Changes: that deviation factor 3 -> 2, and motion thresholds may now
rise (floor 1.5x louder for 5+ minutes, cap 4x) instead of only falling. Result: motion recordings
read present 29 -> 30/30, still person 26 -> 28/30, empty-room MOTION share 0.079 -> 0.053, office
replay walks 19/19 kept. Empty rooms read "present" in 3/18 recordings before and after (day-to-day
drift of the empty-room shape); recalibrate when the room is known empty.
Independent check on the BUET ESP32-S3 recordings (not used for tuning): still person 6 -> 13/36,
empty 2/18 unchanged, walks 20/24 unchanged; every miss is on a receiver with a 7x noisier floor.


## Imou camera offline; live view now says so (2026-10-08)

From at least 08:29 ICT (the oldest log Vercel kept), every "Bật camera" got a live URL and two
playlists from Imou and then no video segment: the relay serves an empty playlist for a camera that
is not sending. The live route now asks Imou's `deviceOnline` first and answers 503 with an operator
sentence when the camera is offline (`onLine` 0) or asleep (4); other failures map to one sentence
per kind and the redacted reason is logged (the catch used to drop it). The media proxy logs a
playlist with no segments. Deployed as 5079922; at 09:08 Imou reported the camera **offline**. This
is the camera's power or Wi-Fi, not the app: recognition on the real camera cannot be tested until it
is back online.

The dashboard's ticket refresh then asked again every 15 s while the camera stayed offline (10 calls
in 2 minutes) without telling the operator why. `readImouLiveAnswer` (`app/hls-recovery.ts`) now
separates a link, a camera that is offline/asleep, and other failures: the banner shows the server's
sentence and the refresh asks once a minute, reconnecting on its own when the camera returns
(0b0ed36). Still offline at 09:10 ICT.

## knife-v3 fine-tune: not better, not promoted (2026-10-07)

Full numbers: `reports/knife-v3-evaluation-20261007.md`. The owner resumed knife training. knife-v2's
`best.pt` was fine-tuned on a laptop CPU (10 epochs, ~37 min each) with v2's data plus 696 Open Images
train knife photos, 1,368 COCO images of a knife touching a person, and 1,342 COCO hard negatives
(people with phones, cutlery, office desks). v2's splits were kept by SHA-256, test leakage check clean.

On the held-out test (690 knife images, 472 without), at the same false-knife rate v3 finds about as
many knife images as v2 (37.3% vs 38.3%): better on large knives in photos, worse on video frames
(web 24.6% vs 31.8%) and small knives. Gate `NOT_BETTER`. On the office frames v3, like v2, scores all
witnessed holds below 0.10. **Production keeps knife-v2; no weight, threshold or manifest change.**

Also found: `imou-review-2026-10-05/frame-0004.jpg` (08:27:07) shows a third probable knife hold that
was filed as "no knife"; and at its production threshold 0.20, v2 raises a false knife on 7% of COCO
images of people with phones, cutlery or office objects (overall 41.6% found, 5.3% negatives with a
false knife). `training/evaluate_knife_candidates.py` reports `at_production_threshold` at a fixed 0.45;
read other thresholds from its sweep. Public photos do not fix the camera misses: the next step needs
labelled frames of knives held at this camera, recorded as separate sessions.

Added: `training/prepare_knife_v3_dataset.py`, `training/configs/knife-v3-cpu.yaml`,
`tests/test_knife_v3_dataset.py`. Datasets, checkpoints and ONNX stay outside the repo.

## HLS diagnostic counters (2026-10-05)

The dashboard performance line records fragment arrivals, seconds since the last
buffered fragment, and fatal/nonfatal errors grouped into fixed network/media/other
categories. Payload URLs, response bodies and arbitrary error strings are never
retained. Counters reset when a new HLS player is created. This adds observations
without changing playback or recovery policy; it does not establish the cause of
the recurring physical-camera buffer gaps or improve model accuracy.

The coarse counters deployed as 0f9c4a5. Initial samples show nonfatal media
events while fragments arrive, but this category includes buffering recovery;
it is not proof of decoder failure. Added an allowlist of stalled/nudge/seek-hole,
append and parsing counters to distinguish these events without retaining raw
details. Playback policy remains unchanged.

Local verification: 960 web tests, typecheck, targeted lint and Next build pass.
Production measurement of detailed counters is pending deployment and a deliberate
reload; the existing camera session remains running until then.

## Knife: why the witnessed holds were missed, person crops, per-gate diagnostics (2026-10-05)

**The two witnessed misses are a model failure, not a pipeline one.** On the
video area of both overlay screenshots of the holds the knife is large and
clearly visible, held upright at about 25-30% of the frame height. knife-v2
scores it 0.01-0.05 against its 0.20 threshold on the whole frame, on crops
around the hand, flipped and rotated; COCO's own `knife` class scores
0.007-0.012. No threshold or confirmation change can recover a 0.02. This
matches v2's public test: knives >= 2% of the frame were found in only 24.1% of
images. The four raw Imou frames (no confirmed knife) score <= 0.03 in every
region. The `results.zip` downloaded on 2026-10-05 is the deployed knife-v2
(same SHA-256), not a newer model. Fixing the misses needs labelled frames of
knives held at this camera: data work, not code. The screenshots are overlay
captures, not raw frames, and are not ground truth.

**Person crops (`app/knife-regions.ts`).** The knife worker now scans each
person's reach region (upscaled at most 1.6x) instead of only the whole frame,
and adds the whole frame when the machine has a run to spare; with nobody, or a
person filling the frame, it scans the whole frame as before. The run count
follows the measured per-run latency so a scan stays inside the 1.5 s result
age. On knife-v2's lab test frames pulled back 3x and re-encoded as a 640-wide
stream (knife ~11 px), with the production COCO person detector: 25/57 found
whole-frame, 52/57 in the crop, no new false knife on 73 negatives. Crops
upscaled 3.2x found only 28/57, hence the 1.6x limit. This helps a small,
distant knife. On the deployed office camera people are 250-470 px tall, so it
mostly falls back to the whole frame and changes nothing for the misses above.
The lab frames are one room: no camera accuracy claim follows.

**Per-gate diagnostics (`app/knife-funnel.ts`).** The knife row ends with the
last scan's gate and highest score, e.g. "lần quét cuối: không thấy (điểm 0.02,
1 vùng)". The performance line counts scans -> candidates -> confirmed in 2/3
scans -> attached to a person, with the run's best score. Unconfirmed
single-scan boxes were drawn dashed ("Dao? 0.23") on the live overlay only;
removed 2026-10-16 at the owner's request (they read as the alert stuttering).
The candidate count in the performance line still shows them; confirmation
logic is unchanged.

**Imou HD is opt-in:** `IMOU_STREAM_QUALITY=hd` selects stream 0; the default
stays the SD sub-stream. Not measured: the extra bandwidth proxied through
`/api/imou/media`, and whether the main stream is H.265.

Verified locally: 956 web tests, `tsc`, lint, model and secret gates,
`next build`. In Chrome against `next start` with an injected camera frame, the
real WASM worker scanned 2 regions at ~200 ms each, found the pulled-back lab
knife at 0.76 (missed by the whole-frame scan) and raised the alert; the
witnessed-hold frame read "không thấy (điểm 0.02, 1 vùng)".

## Full review: three defects fixed (2026-10-05)

A review of the server routes, auth/session, media proxy, Wi-Fi sensing, the
detection loop, Electron and the mobile gateway found no auth, CSRF or secret
exposure problem in the web app. Fixed:

- *Electron camera address.* The camera list sent to the remote web renderer
  kept the URL path, and some DVR/NVR firmwares put the login there
  (`/user=admin&password=…`, `/user=admin_password=…`). The address is now
  redacted, and the shared redactor treats `/`, `;` and `_` as the start of a
  credential pair as well as `?` and `&`.
- *Wi-Fi sensing over Wi-Fi.* Reopening the dashboard within ten minutes
  replayed the previous viewing's stored batches as live data (into automatic
  calibration and the two-minute presence hold), and two batches fetched in one
  poll were both stamped as ending "now", so time ran backwards between them.
  Batches older than 10 s before the board's last post are skipped and a poll is
  laid out on one timeline (`scheduleRemoteBatches`).
- *CSI and camera fusion.* Only the USB mode reached the camera fusion; a board
  posting over Wi-Fi never produced the "CSI gợi ý hiện diện ngoài khung" hint.

Also: Wi-Fi sensing tables are migrated once per connection instead of on every
ingest and poll (two to three fewer Turso round trips per request).

Checked, not changed: `notify` rate limit and Wi-Fi ingest failure limit are per
serverless instance; alert writes use `INSERT OR REPLACE`, so a retried
delivery after operator feedback would clear that feedback.

Verified locally: 935 web tests, 121 Python tests, `tsc`, lint, secret and model
gates, `next build`, E2E smoke (9 checks), Electron compile and test typecheck,
`pnpm audit` (web and Electron) clean at high.

## Imou hour test and follow-up fixes (2026-10-05)

The owner resumed camera-data work. The 08:24:24–09:24:30 ICT session
remained open for 3606 seconds but did not deliver continuous decoded video:
the dashboard counted 80 temporal resets (65 STREAM_STALLED, 15
PLAYBACK_SUSPENDED). These are application counters, not a measured uptime.
Two witnessed knife holds were missed by the deployed knife-v2. There is no
deployment-camera precision/recall benchmark and no new fine-tuning yet.

HLS catch-up now uses the player's segment-aware liveSyncPosition, only when
buffered and more than six seconds ahead of playback, instead of seeking to
buffered end minus two seconds. Three regression cases cover safe holdback,
real delay and unavailable/unbuffered sync targets. This change still needs
a new physical-camera run; it is not a proven fix for every Imou outage.

The camera panel also offers an explicit raw JPEG download without AI boxes,
including frames with no alert, rejecting stale or unavailable video. The
existing alert-only collection misses false negatives. Downloaded frames still
need human labels and recording-level splits before training. No footage is
uploaded by this control. Local validation: 934 web tests, typecheck, lint and
Next production build pass. Model weights and detection thresholds are unchanged.

## knife-v2 release for the owner's camera test (2026-10-04)

The owner requested deploying the trained candidate now and testing the physical
camera later. `public/models/knife/model.onnx` is the Kaggle run 355148631 export
(12,204,781 bytes, SHA-256 `e664c528720a3c8a85c0caff76877023dfc6185c0bec155ff2934d439ba50d81`).
The manifest uses the validation-chosen threshold 0.20. The dashboard now passes
that threshold through its second knife filter; the old fixed 0.45 cutoff would
otherwise discard valid v2 detections after decoding. The asset version is bumped
to prevent loading cached v1 weights. The isolated WASM worker, two-scan
confirmation and person association remain in use.

This is a release for a camera test, **not a deployment-camera accuracy result**.
No physical camera or golden set was available. The public-data numbers and their
limitations in `reports/knife-v2-evaluation-20261004.md` still apply. Data attribution
ships at `public/models/knife/ATTRIBUTION.md`; commercial model licensing remains
undecided. Rollback: restore `public/models/knife/model.onnx` and its manifest entry
from `593c0c7`, then bump `MODEL_ASSET_VERSION` again before redeploying.

Local release checks: 931 web tests, typecheck, lint, model manifest/integrity
gate, secret gate, Next.js production build, and nine isolated HTTP E2E checks
passed. The real v2 graph ran five times in the WASM provider with finite
`[1,5,5376]` output (210-282 ms on this Windows machine). Two new regression
tests failed before the filter fix and passed afterward.

## knife-v2 trained on Kaggle, not promoted (2026-10-04)

Full numbers and caveats: `reports/knife-v2-evaluation-20261004.md`; how to rerun: `docs/knife-v2-training.md`.

Training resumed on a free Kaggle T4 instead of a VPS. knife-v2 (YOLOv8n, 512, drop-in `[1,5,5376]`) was trained on Open Images (v1's selection) plus OD-WeaponDetection held-object frames, split by recording because the publisher's own split leaks frames of one recording into train and test. On the held-out test split, through the dashboard pipeline, at v2's val-chosen threshold 0.20 vs v1 at 0.45: knife images found 5.5% -> 34.2% (lab 2.7% -> 98.7%, web 1.2% -> 26.2%, Open Images 64.5% -> 62.9%), knives under 0.5% of the frame 0% -> 86.5%, negatives with a false knife 4.8% -> 2.1% (no false knife on any held phone, purse, card, bill or pistol). Gate `CANDIDATE_BETTER`.

The lab figure is one room; the web slice is the more general and is still low. **The model is not in production**: no weight was committed and `public/models/manifest.json` is unchanged until a golden set from the deployment camera is scored. OD-WeaponDetection is CC BY-SA 4.0; its effect on shipping the weights is undecided. The trained ONNX and `manifest-knife-entry.json` are in the Kaggle run's output.

## Recognition audit: posture from joints, knife and phone fixes (2026-10-03)

Full numbers, datasets and reproduction: `reports/recognition-audit-20261003.md`.

**Posture now uses body joints when the pose model can see them.** MediaPipe Pose
(the pinned asset that used to run in shadow) is on by default; a fresh decided
pose verdict for a tracked person replaces the box heuristic's claim, a torso
tilted past upright reads `unknown`, and everything else — including legs hidden
behind a desk — is still the box's call (`lib/ai/posture-fusion.ts`). Measured on
POLAR test through the production detector, crop and functions (rule chosen on
val): sitting found 64.6% → 77.9%, standing read as sitting 20.9% → 9.0%, accuracy
on decided sit/stand 78.6% → 91.0%. POLAR is eye-level stock photography; a
high-mounted camera can make a seated person facing it look like standing, which
is unmeasured. Switch: `NEXT_PUBLIC_VISIONAI_POSE_POSTURE=off`. The production
build was driven in Chrome with an injected camera frame: the standing-with-arm-up
case that production labelled "Ngồi" read "Đứng (theo khớp xương)" 57/60 samples.

**Alert-logic defects fixed:** knife confirmation counted one worker scan as two
sightings; a held knife lost its confirmation whenever it crossed a 24px grid
line; one missed knife scan or one missed phone frame restarted the run; intrusion
events named people with a separate numbering from every other alert. All five
have regression tests that fail on the previous code.

**Knife-v1 does not see knives held at surveillance scale.** On OD-WeaponDetection
(not in its training data) it finds 1/42 and 3/127 held knives in Sohas
surveillance frames and 8.2% of Knife_detection photos at the production
threshold, while reproducing its published Open Images benchmark exactly. Person
crops, the COCO `knife` class and threshold changes did not help. The knife
*pipeline* is correct; the *model* needs retraining on CCTV-style data, which
stays paused until VPS capacity exists. Until then the knife row is a detector
of large, clearly visible knives, not a dependable "người cầm dao" alarm.

Phone threshold stays 0.22 (Sohas: 79% recall on held phones, but purses/cards
trigger it; raising it costs the small-phone recall an office camera depends on).

Verified locally: `tsc`, 929 web tests, 100 Python tests, lint, model manifest
gate, secret gate, `next build`, isolated E2E smoke (9 checks).

**Same day, outside recognition:**

- *Security.* The CI audit started failing on advisories published 2026-10-02/03,
  including a critical Next.js RCE in `next/og` (GHSA-vcvr-r3jv-pc5j). Next is
  now 16.3.8; fast-uri, undici and brace-expansion are pinned to patched releases
  by range-scoped overrides in both workspaces. Two advisories have no patched
  release and are ignored by GHSA id only, each with its single dev-time path
  written beside it (`pnpm-workspace.yaml`, `electron/pnpm-workspace.yaml`).
- *Flaky test.* `lib/wifi-sensing/remote-store.test.ts` forged a token by
  writing 'A' over a last character that is 'A' one time in sixteen; it now
  always changes a character. Six further full local runs: no other failures.
- *Danger push latency.* A knife alert's Telegram push no longer waits for the
  two database writes; it starts first and runs alongside them.
- *Deploy/CI.* `6445589` passed both `VisionAI CI` and `verify` and served
  `/api/health` with database `ok`. On that deployment, an injected camera frame
  in the authenticated dashboard read "Đứng (theo khớp xương)" 40/40 samples with
  the pose worker at p50 78ms, so the worker runs under Vercel's build and CSP.
  The live Imou camera could not be checked: Imou itself returned "Device no
  response… error code 12012"; the dashboard reported it as an unusable frame
  (camera-quality warnings 14:28–14:33, history only, no push).

## ESP32-C6 Wi-Fi CSI on the real board (2026-10-01)

Wi-Fi Sensing is behind `NEXT_PUBLIC_VISIONAI_WIFI_SENSING`. The owner enabled it in Vercel
Production on 2026-10-01 and redeployed `72024a3`; on `visionai-vn.vercel.app` the live board
showed MOTION while a hand waved over it. The other stability-mode modules stay off.
Firmware 0.5.0 adds a 300 ms jitter for walking: on a 45-minute office recording 17/19 walks to
or from the desk reached MOTION. Other people's walking and a motionless person are unvalidated.
Calibration is automatic: it starts on connect and refines itself to a recurring quiet level,
so the Calibrate button is optional. Presence holds for 2 minutes after the last motion
(occupancy); a motionless person was not separable from an empty desk (best feature AUC 0.76–0.79).
Firmware 0.6.0 can run from a phone charger: after a one-time pairing over USB it posts to
`/api/wifi-sensing/ingest` with a per-device token (hash stored in Turso), and the dashboard
reads it back without USB. Measured end to end against a LAN dev server.
The work that lived only in an uncommitted copy (`Documents\ChatGPT\New project 3\du-an`)
is now in the repository: the strict serial protocol v1 parser, the calibration engine,
the ESP-IDF firmware, and a new Arduino firmware in `firmware/esp32c6-csi-arduino`.

Measured on the ESP32-C6FH4 at COM3 with Arduino-ESP32 3.3.12 (ESP-IDF v5.5.5):
the board joins the 2.4 GHz AP, all CSI setup calls return `ESP_OK`, and AP CSI arrives at
about 21 frames/s. A 10-minute capture had 0 malformed lines, 0 sequence gaps and 0 drops.
The router sends HE SU frames to the C6; a legacy + HT20 CSI configuration received none.
Chrome Web Serial on localhost displayed the live board, calibrated, and reconnected with a
restored baseline. The calibration engine was rewritten because its fixed multipliers never
left NO PRESENCE on real HE CSI; thresholds now come from the empty-room 95th percentiles.

Firmware 0.4.0 detects a hand waving over the board: on a labeled recording replayed through
the real engine, 16/16 waving phases were detected and still phases stayed mostly quiet,
whichever still phase was used for calibration. Not validated: walking, standing still or
presence at room scale. Details and numbers are in
`docs/WIFI_SENSING.md`. Opening the port from a browser can reset the board (DTR/RTS); it
reassociates in about 10 s.

## Imou short-stall burst refresh (2026-09-28)

After the one-hour run below showed 21 `STREAM_STALLED` tracker resets clustered
within roughly nine minutes, commit `6f54a36` added one bounded early HLS source
refresh when three *distinct* short visible-playback stalls occur within 60
seconds and the current source has been loaded for at least two minutes. A
fresh manifest clears the burst history. An isolated stall, a paused or hidden
video, and an unusable frame do not trigger it. This changes stream recovery,
not posture classification, model weights, production posture thresholds, or
alert rules.

Vercel `/api/health` reported commit `6f54a36` healthy with database `ok`.
Both GitHub Actions workflows (`verify` #171 and `VisionAI CI` #110) succeeded.
In a visible, authenticated Imou web run from about 16:36 to 16:42 ICT, the
dashboard scored 1,972 fresh frames with zero stale checks, 30 unusable checks
and one `PLAYBACK_SUSPENDED` tracker reset during the ordinary four-minute HLS
ticket refresh. The video resumed; the final rolling window reported inference
p95 85 ms and cycle p95 99 ms, with zero inference errors or engine restarts.
The short-stall burst path did **not** occur during this run, so its behavior
has unit-test coverage but no live evidence of improved outage frequency.
The camera was stopped afterward. No footage was saved. This is not a posture
accuracy benchmark; the observed standing person behind a desk remains an
unresolved occlusion case. Pose shadow stayed off and did not affect alerts.

## One-hour Imou web run and conservative posture guard (2026-09-28)

Production commit `7e87dcf` was run on the configured Imou Cloud camera from
14:50:25 to 15:51:19 ICT (over one hour), with the browser page visible. The
camera was stopped afterward. The final dashboard counted 15,398 fresh/scored
frames, 613 stale checks, 478 unusable checks, and 36 temporal resets:
`STREAM_STALLED:21` and `PLAYBACK_SUSPENDED:15`. Inference p95 was 116 ms and
cycle p95 155 ms in the final rolling performance window; these are device and
session measurements, not posture accuracy. The HLS source refreshed about
every four minutes before its five-minute media ticket expired. Each refresh
briefly paused playback and discarded temporal evidence. Stalls still clustered
around minutes 27–36 despite proactive refresh, then recovered. The UI clearly
reported stale video and removed detection overlays instead of treating old
pixels as fresh. Web HLS is not yet proven reliable for unattended monitoring.

Before the run, a standing person near the frame edge was visibly labeled
`sitting`. `inferCoarsePosture()` now returns `unknown` for person boxes inside
the one-percent frame boundary band; the track stabilizer cannot overwrite a
current `unknown` with an older posture vote. The same edge case was visibly
`unknown` after deployment. At minute 55, a person standing behind a desk with
legs occluded and arms spread was still visibly labeled `sitting`. Bbox aspect
ratio cannot resolve that case reliably; no further posture ratio/confidence
threshold was tuned from this unlabeled session. The existing MediaPipe pose
asset passed `models:verify`, but shadow remained off and no model output
affected alerts. No footage was saved or committed. No CCTV accuracy benchmark
or false-positive rate was calculated.

## Imou foreground recheck and playback diagnostics (2026-09-28)

Production commit `e74bcea` played the configured Imou feed at 640×480 with
WebGPU inference around 4–5 FPS. In a 40-second interval with the browser tab
visible, media time advanced continuously, the HLS buffer held about 0.45–4.37
seconds ahead, and the frame counter added no stale frames or tracker resets.
The displayed inference p95 was about 202 ms against a 140 ms diagnostic budget.
These are runtime observations, **not posture accuracy or a CCTV benchmark**.

The earlier reset number was cumulative across camera restarts in the same page,
so it could not be interpreted as an outage count for that one run. Reset
diagnostics now start from zero on each camera run. A hidden page and a paused
video are named `PLAYBACK_SUSPENDED`; neither triggers Imou recovery merely
because Chromium suspended video playback. A genuinely frozen visible stream
still follows the existing 12-second recovery policy. No model, posture
threshold, HLS buffer setting or alert rule changed. Longer foreground and
overnight camera soaks remain needed before claiming operational stability.

## STT request schema correction (2026-09-24)

The OpenAI file transcription request now sends `languages[]` for
`gpt-transcribe`, matching the current OpenAI API, while the explicitly
supported older models use singular `language`. Multipart FormData and its
serialized wire shape are covered by tests. No `OPENAI_API_KEY` or spoken WAV
fixture was available in this session: **LIVE OPENAI STT NOT VERIFIED**. An
explicitly gated live smoke script is documented in
`docs/operations/voice-ptz.md`; it does not run in CI.

## Desktop microphone Voice PTZ (2026-09-24)

Electron renderer now captures the operator's PC microphone, uses the existing
PCM voice activity detector, sends bounded PCM16 mono WAV to an authenticated
server STT route, then sends the final transcript through the existing
activation, VoiceAgent, Electron bridge, and ONVIF PTZ path. The server has a
real OpenAI transcription provider; the mock remains test/development only.
Push to talk and an explicitly started wake phrase listener are supported.
STOP bypasses movement permissions through the trusted bridge. Movement still
requires the global and per-camera PTZ gates plus real ONVIF capability.
Raw microphone audio is not stored. TTS is unavailable and labeled as such.

This is **code verified / hardware not verified**. No physical PC microphone,
STT API key, or ONVIF camera was available in this session. The release flags
remain off by default. Setup and a physical acceptance checklist are in
`docs/operations/voice-ptz.md`.

## VisionAI Mobile companion (2026-09-24)

An opt-in Android/iOS Expo app and Electron HTTPS gateway were added on `main`.
The gateway serves temporary HLS from cameras already saved in Electron and
routes Vietnamese push-to-talk transcripts through an allowlisted, deduplicated
ONVIF PTZ path. Native iOS/Android speech recognition is used. Both mobile view and
mobile PTZ are off by default. The mobile per-camera PTZ allowlist is local to
Electron and separate from the web database's `voice_ptz_enabled` setting.

Parser and command-guard unit tests, 838 web tests, Electron selftest (10/10),
web lint/typecheck/build, mobile typecheck/Expo Doctor and Android/iOS JS bundles
have passed. A temporary Electron HTTPS gateway check passed auth, origin,
secret filtering, feature gate and retry deduplication. No phone, microphone,
trusted TLS deployment, or ONVIF camera was available for physical validation,
so video playback and real movement remain **hardware not verified**.
See `mobile/README.md` for deployment and remaining limits. The prior status
below remains the record for the hosted dashboard and its model/camera soak.

**This file is the source of truth.** `CURRENT_STATUS.md`, `HANDOFF.md`, `HANDOFF_TRAINING.md`
and everything under `reports/` are history. Where they disagree with this file, this file wins;
where this file is silent, verify against Git, GitHub Actions and production before believing them.

Every line below was verified against the repository, the live deployment or the GitHub API on the
date given. Nothing here is carried over from an earlier document on trust. Where something could
not be verified, it says so instead of guessing.

```
Last verified:   2026-09-23
Runtime code:    current main, with stability mode enabled by default
Main HEAD:       this status-document commit
Production URL:  https://visionai-vn.vercel.app
Deployment:      IN SYNC — GET /api/health reported commit 0b8a24d1336e,
                 database "ok", backend "turso", after the media-ticket fix
CI:              not re-checked from this session (no gh CLI available here);
                 local gates all pass — see "The ~60s cut-out was ours".
```

## The knife detector runs again, in a worker, 2026-09-21

It had been off on every WebGPU machine since `101e9d1`. It is back, isolated:

```
MAIN PAGE            ORT WebGPU      person, phone, posture
 +-- knife worker    ORT WASM only   knife-v1 only
```

`app/knife-worker.ts` is a dedicated worker — a separate realm with its own
WebAssembly memory — that imports the wasm-only ORT build. The built chunk was
checked rather than assumed: it references only `ort-wasm-simd-threaded.wasm`
and `executionProviders:['wasm']`.

The worker does not decode. It returns the raw output tensor plus the letterbox
geometry, and `decodeDetections()` on the page — the same function the WebGPU
models go through — turns that into boxes, so there is one decoder in the
system. `letterboxGeometry()` and `pixelsToTensor()` were extracted for the same
reason.

### Measured on production, 15 minutes, commit `f9961e2`

```
knife worker   895 inferences   ~60/min   p50 315ms / p95 333ms
               1,021 frames dropped (backpressure), 0 stale, 0 errors, 0 restarts
main pipeline  3,563 frames scored   ~237/min   WebGPU throughout
               posture "tư thế 100% nhất quán" sustained, 14 tracker resets
errors         zero OOB, zero getBindGroupLayout, zero timeouts, zero hash failures
heap           oscillating 25-84MB across the run, no monotonic growth
```

**The worker costs the core pipeline nothing measurable**: 237 inferences/min
with it against 224/min without, which is inside the run-to-run spread.

Frames are offered, never awaited. The detector takes ~315ms and the loop runs
every ~100ms, so the client drops frames while a run is out rather than
queueing — the newest frame always wins, and an answer about a frame from ten
seconds ago can never be attached to the people standing there now.

### Fail-closed, verified against a real outage

The camera went offline mid-verification (Imou's own frame: *"Device no
response... error code 13002"*). Every detector reported **not assessed**
rather than safe:

| Row | Reading |
|---|---|
| Tư thế | `Chưa quét` |
| Điện thoại | `Không đánh giá · ảnh không đủ chất lượng` |
| **Dao** | **`Chưa quét · chưa có kết quả cho khung hình này`** |
| Vùng cấm | `Không đánh giá · ảnh không đủ chất lượng` |

Stopping the camera during the soak also caught the knife row still reading
"Không phát hiện" while nothing ran — a finding from a detector that had not
looked. Both the initial state and `resetDetectionState()` now clear to
"Chưa quét", like every sibling readout (`c5c76fe`).

### Not yet measured: knife-v1 against a real knife on this camera

The runtime is proven; the accuracy on this camera is not. That needs a knife in
front of the lens, which is a physical action, and the camera is currently
offline. **No retraining decision should be taken before that measurement.**

The existing offline baseline stands until then —
`reports/knife-model-benchmark.md`, 162-image external test split: precision
0.668, recall 0.596, mAP50 0.625, and 14 false-positive boxes across 100
hard-negative images.

## The browser inference crash, isolated 2026-09-21

Narrowed to a single model by running the deployed dashboard twice through
Chrome DevTools, identical except that the second run never fetched the knife
detector. Intel gen-12lp (Iris Xe), WebGPU, live Imou camera:

| | with knife | without knife |
|---|---|---|
| Primary error | `t=24.0` `getBindGroupLayout` on the knife probe | none |
| Cascade | `t=24.1` `memory access out of bounds` | none |
| Engine | dead at `t=31.8`, stopped at `t=40` | healthy throughout |
| Frames scored | 1 | **168/168 by t=60**, zero failures |
| Posture | `tư thế 0% nhất quán` | **`100% nhất quán`, 5/5 votes** |

So it is neither a generic `onnxruntime-web` fault nor an app lifecycle race:
same page, same runtime, same camera, one optional detector removed. The knife
session *creates* on WebGPU and corrupts the shared heap on its first run, and
the heap belongs to the page, so every healthy detector dies with it.

**"tư thế 0% nhất quán" was never a posture bug.** The vote needs three
observations and the engine was dying before the second.

The same model on the WASM provider is healthy — created 38ms, ran 534ms,
steady 501/572/510/639ms, output `[1,5,5376]`. But WASM only runs off the main
thread when ORT's proxy worker is on, and that worker is off exactly when WebGPU
is on. So the knife detector loads on the proxy/CPU runtime and is declared
unavailable on a WebGPU runtime (`knifeModelLoadable()`), rather than spending
the primary pipeline on an optional secondary one. Unavailable is not an
all-clear: a run without a knife session reads "không đánh giá được", never
"Không phát hiện".

**Resolved 2026-09-21 (see "The knife detector runs again, in a worker"):** this read "the knife detector does not run on a WebGPU machine". Making it
run needs either a per-model execution provider (one ORT runtime cannot mix,
`wasm.proxy` is fixed at init) or a knife export whose graph the WebGPU provider
can execute.

### The ~60s cut-out was ours, not Imou's — fixed 2026-09-23 (`0b8a24d`)

The camera visibly "runs for a minute, cuts out, comes back". Measured by
tagging every `/api/imou/media` request with its ticket and recording each
ticket's first success and first failure:

    ticket DW5VdrCeC   ok 18.2s -> 67.0s    first 502 at 68.9s
    ticket 6G_CqPBb2   ok 79.8s -> 126.6s   first 502 at 127.3s

502s arrive in bursts about 58 seconds apart, and within a burst the *same*
ticket fails four to six times in a row before a replacement is fetched.

**Those numbers are the dashboard's own session heartbeat, not Imou.**
`app/page.tsx` calls `/api/auth/session` every 60 seconds to slide the idle
window; each call mints a new token — new `expiresAt`, new random nonce — and
overwrites the cookie. `lib/media-ticket.ts` bound every ticket to that
cookie's *value*, so each heartbeat killed every ticket then outstanding,
including the one the player reuses to refresh its HLS playlist. hls.js retried
that permanently dead ticket four to six times, gave up, and rebuilt the
pipeline from a fresh `/api/imou/live`.

Proven on production by isolating the heartbeat, same upstream URL throughout:

    ticket, first fetch          200
    ticket, repeated             200
    GET /api/auth/session        200   <- heartbeat rotates the cookie
    same ticket                  502
    same ticket again            502
    fresh ticket, minted after   200   <- Imou was healthy the whole time

Tickets are now bound to `issuedAt`, which `createSessionToken` preserves
across renewals, and the parameter is a `number` so passing a token back in is
a compile error. After the deploy the same ticket survived three consecutive
rotations, and tampered or forged tickets were still refused.

This also explains the earlier failed attempt. A proactive playlist refresh at
35s was implemented and deployed (`ac336d2`), **did not work, and was reverted
(`683afef`)**: minting new tickets at 35s cannot help when the thing that
invalidates them fires at 60s, out of phase. That run's two conclusions were
half right, and the half that was wrong sent the next three investigations at
the vendor:

1. **The expiry is not the URL's age** — correct, and it was not Imou's session
   cycle either. It was our cookie rotation. Attributing it to Imou was an
   inference from the cadence, never a measurement of Imou.
2. **The ~8s gap is the cost of rebuilding the HLS pipeline** — correct and
   unchanged. That cost is now paid far less often, because the pipeline is no
   longer torn down once a minute by a self-inflicted 502.

The bounded 502 recovery in `app/hls-recovery.ts` is kept as it is: it is still
the right response to a genuine upstream failure. What changed is that it is no
longer triggered by us every 60 seconds.

#### Measured on production after the deploy, 5.4 minutes on the live camera

```
502s           0 of 123 media requests      was 38 in a single minute pre-fix,
                                            and 108/756 in the best pre-fix run
/api/imou/live 1 fetch for the whole run    was one per ~60s, each costing a
                                            6-12s pipeline rebuild
video          242.6s played of 323s        renders the real scene; pre-fix the
               640x480, readyState 4        panel was black through the stalls
detection      496 frames scored, knife     person 74-84%, "tư thế 100% nhất
               ran 136x, 0 errors/restarts  quán", and a real "ngồi cầm điện
                                            thoại · người #2" alert fired
```

**What is fixed and what is not.** The self-inflicted outage is gone: zero 502s
and a playlist ticket that lasted the entire run. What remains is 13
`STREAM_STALLED` resets in 5.4 minutes — genuine gaps where Imou's substream
stops delivering new frames (the feed itself runs near 1.5 new frames/second),
now handled by the recovery path rather than caused by us. That residual is the
next thing to measure, and it is a different problem from the one this fixed.

### A paused video that could play

With the engine healthy the run still stopped watching after about a minute:
three frames scored between `t=90` and `t=150`, 549 tracker resets. The element
was paused at `readyState` 4 with a full buffer, on a page reporting
`visibilityState: "visible"` and `hasFocus: true`, with no play or pause event
for the whole window — and a manual `play()` resumed it for good.

`keepPlaying()` only asked on two edges, the element's `pause` event and
`visibilitychange`. `play()` rejects during a stream rebuild, the rejection is
swallowed, and by then the element is already paused: no second `pause` event
can arrive and the page stays visible, so both edges are spent. The throttled
attempt now also runs on a timer (`RESUME_CHECK_MS`).

Resets are also idempotent now. Only a fresh frame contributes evidence, so
after the first reset the next 540 had nothing to discard.

### Verified on production, ddfa903

A 10.5-minute authenticated run against the live Imou camera:

```
 2,349 frames scored by t=630 · 4.3-5.2 FPS · WebGPU throughout
 resets  10 in 10.5 min (all STREAM_STALLED), was 549 in 2.5 min
 posture "tư thế 100% nhất quán" sustained
 errors  zero OOB, zero getBindGroupLayout, zero inference timeouts
 imou    11 reconnects in 10.5 min; 108/756 media 502s, all recovered
```

Three start/stop cycles afterwards: heap returned to ~10MB on every stop
(79 -> 10 -> 37 -> 37 -> 11 -> 10 -> 38MB), the loop genuinely stopped each
time, one `<video>` element throughout, zero errors.

## Deployment topology, measured 2026-09-21

`/api/diagnostics` reported `region: "iad1"` — Virginia. Imou serves from
`openapi-sg.easy4ip.com` in Singapore and the operator is in Vietnam, so every
video segment was crossing the Pacific twice:

    Vietnam (browser) -> Virginia -> Singapore -> Virginia -> Vietnam

`vercel.json` now pins `regions: ["sin1"]`, verified live: region reads `sin1`.

Measured either side of that change, from a browser that throttles background
media — so treat the video numbers as directional, not as a benchmark:

| | iad1 | sin1 |
|---|---|---|
| Playlist request (every ~2s, on the critical path) | ~1,000–1,200ms, 12/12 samples | **p50 383ms** |
| Media 502 rate | 21%, 16%, 15% across three runs | **11%** |
| **Turso latency** | **129ms** | **~900ms, 5 samples** |

**The database regressed and that is not in dispute.** Turso answers in ~900ms
from Singapore, which places its primary near US East. The trade was taken
because the media proxy moves 300KB every two seconds on the path the product
exists to serve, while the database is touched per alert and never inside the
detection loop — but it is a trade, not a win.

**The change that makes it a strict win is not in this repository.** Moving the
Turso primary (or adding a replica) to a Singapore region would put both the
functions and the database next to each other; the 129ms figure would then be
beaten rather than traded away. Until that happens, reverting is one line:
delete `regions` from `vercel.json`.

Why no amount of code could have fixed this: segments are on a two second
target duration, and each fetch through the proxy took 0.6–2.7s from Virginia.
The player could never hold the live edge, so it asked for segments Imou had
already rotated out of its sixteen second window and had them refused in
338–609ms — an order of magnitude faster than a success, because nothing was
ever transferred.

## Bugs found by running production against the real Imou camera, 2026-09-21

The defects below were found by driving the deployed dashboard with the live Imou
stream rather than by reading the code. Detection itself worked: posture
reported a person at 87% and then 92% on real camera video.

| Fix | What was wrong |
|---|---|
| `59d2390` | A stopped camera kept reporting the previous run's FPS, backend and signal readings, underneath the headline saying it could not start |
| `25d5ac5`, `bc61220` | The operator's error banner printed ONNX Runtime internals verbatim, including a path from the dependency's build machine |
| `b620faf` | **The Imou stream never reconnected.** A fatal player error after startup reached a promise that had already settled, so the stream stopped and the camera stayed blind until a person pressed the button |
| `008cceb` | Model loading warmed up a proxy session, timed out without cancelling it, changed a global WASM flag after runtime initialisation, then reused a `Uint8Array` whose buffer the proxy worker had transferred and detached |
| `29e1632` | The dashboard showed the local webcam name while Imou was selected, counted two unpublished models in `0/5`, and could show “Sẵn sàng” plus stale loading text while startup had failed |
| `b8c472b` | A timed-out ONNX inference was retried/released even though the underlying native/WASM call was still executing, allowing overlapping access to a faulted runtime |

### Browser inference crash: root cause and containment

In the authenticated production run, Imou connected and live video played. Model loading then
stalled at `0/5`; the old fallback path reported WASM corruption and closed the entire automated
Chrome window. This separates the two systems: the camera/vendor path was healthy at that point;
the browser model loader was the failing component.

`onnxruntime-web` proxy mode transfers `model.buffer` to its worker. A transferred buffer is
detached in the sender. The former warm-up used that caller-owned byte array, raced the operation
against a 20-second timer (which does not cancel the operation), flipped `ort.env.wasm.proxy`
after the runtime had already initialised, and tried to build another session from the detached
bytes. The corrected path now sets environment flags before the first session, creates exactly
one session and one probe per backend attempt, supplies a fresh byte copy to each attempt, and
quarantines a timed-out runtime instead of retrying or releasing an in-flight session. Recovery
requires a reload, which is safer than continuing with shared WASM state of unknown integrity.

After deployment, unauthenticated health and deployment checks passed. A second authenticated
camera/model run is still pending because the old crash ended the browser process and its login
session; no password was read, changed or retrieved to work around that boundary.

The reconnect defect is the serious one for a system meant to watch a shift. It was
reproduced: six `/api/imou/media` requests returned 502 mid-stream, video
stopped, and nothing tried to recover.

### Measured, not assumed: an Imou media URL does not stay valid

A proxied media URL that returned `200` was re-requested, unchanged, and
returned `502` **four and a half minutes later** — before the five-minute
`TICKET_TTL_MS` in `lib/media-ticket.ts`, so Imou's own signed upstream URL
expires on a schedule of its own as well. A live stream therefore cannot hold
one source URL, which is why the recovery plan in `app/hls-recovery.ts`
escalates a network failure to a fresh URL from `/api/imou/live` instead of
retrying the same one.

Until this pass, `app/api/imou/media/route.ts` caught every failure with an
empty `catch {}`, so none of those 502s could be attributed to a dead node, an
expired ticket or an expired upstream URL. The cause is now logged, redacted,
to the platform log; the browser response is unchanged.

### Verified end to end, 2026-09-21

The reconnection was watched working on production against the live Imou camera,
not merely unit-tested. One run, 6.4 minutes, well past the five-minute mark
where the media URL goes stale:

```
 60s  fps 3.8   "Mất luồng Imou Cloud, đang kết nối lại (lần 1/6)…"
 80s  fps 12.5  banner cleared, /api/imou/live called again, video flowing
100s  …         detection back: "Ngồi · người 88%"
...
380s            sixth recovery, camera still running
```

Six outages, six recoveries, `/api/imou/live` called six times, and posture
detection kept producing results across all of them (person 82–93%). Before
this work the first of those outages would have ended monitoring for good.

Two things the same run showed that are worth keeping in mind:

- the stream dropped roughly once a minute in that environment, which is a
  browser pane that pauses background video, not a fair measurement of Imou's
  own stability. The recovery is proven; the drop rate is not a number to quote.
- a paused video is not a dead stream, and treating it as one would let a
  dashboard in a background tab spend its retry budget and then stop its own
  camera. `isStreamStalled()` takes the element's paused flag for that reason.

## Branch consolidation, 2026-09-21

Four branches were merged into `main` and deleted. `origin` now holds `main` and one branch.

| Branch | Outcome |
|---|---|
| `refactor/dashboard-side-column` | merged — side column extraction, one crowd threshold |
| `feature/active-learning-auto-dataset` | merged — Active Learning phases 1 and 2 |
| `train/ut-interaction-punch-v1` | merged — training-side only |
| `feature/real-cctv-source-pipeline` | merged — training-side only |
| `feature/locateanything-teacher-v2` | **not merged, kept** — see below |

`feature/locateanything-teacher-v2` must not be merged as it stands. Every file on it is already
byte-identical to `main` except `app/vision-base.ts`, where `main` is 48 lines newer: the branch
still carries `cocoClasses = manifest.phoneFallback.classes`, reading the class list of the two
primary detectors out of a manifest entry that is `published: false` and whose 117 external-data
files have never existed. Commit `62ffbf1` replaced that with an explicit `COCO_CLASSES` list for
exactly this reason, so merging the branch would reintroduce the defect in the production
inference path. Its unique content — the teacher pipeline, the docs, the Python test and the
inference scheduler — is already in `main`.

Two local-only branches were also left alone, and deleting them would destroy the only copy:
`feature/alert-history-sqlite` (9 commits, 93 behind, 19 merge conflicts) and
`research/github-upgrades-20260903` (5 commits, 93 behind, 9 conflicts). Both conflict in
`app/api/alerts/route.ts`, `app/page.tsx` and `electron/rtsp.ts` — files the audit rewrote — so a
mechanical merge would overwrite security fixes. They carry real unmerged work (the camera wall
preview, the Electron camera watchdog, the real-RTSP harnesses) and need their own integration
pass, not a merge commit.

### What was verified before that push

Run locally on the merge result, not asserted: `tsc --noEmit` clean · 724 web tests pass ·
100 Python tests pass · lint 0 errors (5 `<img>`/unused-var warnings, the baseline 4 plus the same
warning class from the merged review panel) · secret gate pass (492 files) · model manifest gate
pass · production build exit 0.

Verified against production after the deploy: `GET /api/health` → `commit: "3c6c25e52a93"`,
`database: "ok"`, `backend: "turso"`. `/` → 307 `/login`; `/login` → 200. The newly deployed
routes fail closed unauthenticated: `/api/ai-review/candidates`, `/api/ai-review/export` and
`/api/model-lab` all → 307 `/login`.

**No model changed and no inference path changed.** The Active Learning work collects and labels
candidates and evaluates a candidate in shadow; `ModelKey` is still
`phone | posture | phoneFallback | weapon | knife`, and detection accuracy on this deploy is
identical to the previous one.

The audit commits were fast-forwarded onto `main` (no force push, no rebase; `origin/main` was a
strict ancestor). Both workflows were watched to completion rather than assumed from a successful
push, and the two new gates were confirmed to have actually executed:

- `verify → web → Model manifest matches shipped assets` — success
- `VisionAI CI → web → Model manifest matches shipped assets` — success
- `VisionAI CI → security → Reject committed secrets and credentialed URLs` — success

## How this was verified

| Claim | Method |
|---|---|
| Production deployment | `GET /api/health` must match current `origin/main`, with `database: "ok"`, `backend: "turso"`; the final value is checked after every push |
| Deploy smoke | `/` → 307 `/login`; `/login` → 200; CSP/HSTS/COOP/COEP/CORP/XFO all present |
| Protected APIs fail closed | unauthenticated `GET`+`POST` on alerts, video-events/ingest, video-search, voice/settings → **307 `/login`**; `/api/auth/session` → 401 |
| Database live | same response → `database: "ok"`, `backend: "turso"` |
| CI green | Signed-in GitHub Actions UI; both current-main web workflows and the latest runtime Windows workflow completed successfully |
| Auth fails closed | `GET /api/auth/session` unauthenticated → `401`; all other API paths → `307 /login` |
| Model assets | SHA-256 of every published manifest entry recomputed from disk |
| Fall V2 metrics | `reports/vps-2026-09-15/fall-r3d18-v2-test.json` read directly |
| No real CCTV | `datasets/camera-real/`, `datasets/golden-cctv/` contain only schemas and `.example` files |
| No signing cert | GitHub API: repository has **0** Actions secrets |
| No release ever | GitHub API: repository has **0** releases |
| Branch protection | GitHub API → `403 Upgrade to GitHub Pro` (plan, not permission) |
| Diagnostics fails closed | unauthenticated `/api/diagnostics` → **307 `/login`**, no body leaked |

## Production features

Working and verified in production:

- Web dashboard behind session auth (`__Host-` cookie, HMAC-signed, 30 min idle / 12 h absolute).
- Login with shared-database throttling, origin check, and fail-closed behaviour when the
  attempt ledger is unreachable.
- Turso-backed persistence for alerts, video events, voice store and the login throttle. No local
  SQLite fallback on Vercel — the store rethrows rather than silently degrading.
- Video event ingest, search and retention.
- Person, phone and posture detection in the browser, served by one shared COCO detector.
- Standalone knife detection.
- Telegram alert delivery.
- `/api/diagnostics` — authenticated operator diagnostics (database reachability and latency,
  row counts, model inventory with hashes, retention ceilings, Telegram configured yes/no).
  Reports shape and state, never secret values. Authenticated same-origin `/api/telemetry` accepts
  only an 8 KiB strict metrics allowlist, rate-limits each client to one snapshot per 15 seconds,
  retains at most 100 clients, and rejects URLs, free text, frames and credentials.
- Strong response headers: CSP, HSTS preload, COOP/COEP/CORP, `frame-ancestors 'none'`,
  `no-store` on every authenticated response.

### Stability mode, 2026-09-21

Five optional modules are now opt-in and default off: Active Learning, Model Lab, Video Search,
Voice/PTZ and Wi-Fi Sensing (Wi-Fi Sensing re-enabled in production 2026-10-01). With their flags absent, they do not mount, call APIs, start timers,
import legacy events or collect inference samples. The dashboard states exactly what is disabled.
Core camera/Imou, the three published model entries, alerts and bounded telemetry remain enabled.
The server routes stay authenticated and deployed so no stored data is deleted. Re-enable one at
a time using `docs/operations/stability-mode.md`, only after its camera soak passes.

## Shadow features

Pose Landmarker Full is a pinned, SHA-256-declared MediaPipe asset in
`app/pose-assets.ts`. **Superseded 2026-10-03:** it is no longer shadow-only. Its
fresh verdicts refine posture through `lib/ai/posture-fusion.ts` (see the top
section and `docs/pose-shadow-mode.md`); the box-vs-pose comparison remains in
diagnostics. There is still no real-CCTV posture benchmark. Fall V2 is not wired
into the application at all (see below).

## Disabled features (fail-closed, by design)

`lib/ai/behavior-capabilities.ts` marks these unavailable with a reason, and the UI shows the
reason rather than a dead toggle:

- `punching`, `fighting`, `slapping`, `holding_weapon` — no valid production model.

`activeWeaponClassIds()` returns `[]`, so the nine-class weapon model cannot emit alerts even if
someone published it. This is enforced by `app/behavior-availability.test.ts`.

## Model inventory

| Key | Published | Asset on disk | SHA-256 | Serves |
|---|---|---|---|---|
| `phone` | yes | `public/models/coco/model.onnx` | verified match | COCO class 67 |
| `posture` | yes | `public/models/coco/model.onnx` (same session) | verified match | COCO class 0 |
| `knife` | yes | `public/models/knife/model.onnx` (12,204,797 B) | verified match | single class |
| `phoneFallback` | no | — (117 external files never shipped) | — | nothing |
| `weapon` | no | — (117 external files never shipped) | — | nothing |

The manifest's `phone` and `posture` entries still carry vestigial `url`, `classes` and `threshold`
values that the runtime replaces: `normalizeManifest()` in `app/vision-base.ts` points both at the
shared COCO detector. **The file on disk is not what the runtime loads** — read it through
`normalizeManifest()` or you will be reasoning about two models that nothing loads.

`scripts/check-model-manifest.ts` (`pnpm run models:verify`) now enforces, in both CI workflows,
that every published entry resolves to a real file whose hash matches.

## Model accuracy

**No model in this repository has been measured on real CCTV footage.** Every number below comes
from a different domain, and none of them predicts camera performance.

| Model | Metrics | Test domain | Verdict |
|---|---|---|---|
| knife-v1 | P 0.668 · R 0.596 · mAP50 0.625 · mAP50-95 0.333 | 162 Open Images V7 stock photos | Deployed. **Not** a CCTV accuracy claim. |
| fall_r3d18_v2 | Acc 64.58% · P 61.67% · R 77.08% · F1 68.52% · FP 23 · FN 11 | independent test split | **Training only.** Not promoted. |

Knife caveats recorded in `reports/knife-model-benchmark.md` and confirmed still true: 0 small/far
knife instances exist in the test set, so "small knife" and "distant knife" are unbenchmarked; at
conf ≥ 0.25 about 6% of hard-negative images produce at least one false knife box.

### Fall V2 status: `training only`

Not `candidate`, not `shadow`, not `production`. Verified by search: `fall_r3d18`, `r3d18` and
`fall` appear nowhere in `app/`, `lib/` or `electron/`. `ModelKey` has no `fall` member. The
weights exist under `runs/visionai/fall_r3d18_v2/` and nothing loads them.

At 61.67% precision it would raise roughly two false alarms for every three true ones. It must not
be promoted to an alerting path. If it is integrated at all, shadow mode first: run, record
prediction and confidence, emit no alert and no notification.

## Dataset inventory

| Dataset | State |
|---|---|
| `datasets/camera-real/` | **empty** — `.gitkeep` + one `.example.jsonl` |
| `datasets/golden-cctv/` | **empty** — `README.md`, `schema.json`, `manifest.example.jsonl` |
| `datasets/yolo-knife` | Open Images V7 stock photos (train/val/test) |
| fall v1/v2 | prepared splits, reports under `reports/vps-2026-09-15/` |

The golden CCTV set has schema, tooling and documentation, and **zero footage**. This is the single
biggest blocker to any credible accuracy claim.

## Deployment status

Production is in sync with `origin/main` and healthy. Vercel holds the production secrets
(`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `VISIONAI_SESSION_SECRET`, `VISIONAI_PASSWORD_HASH`);
GitHub holds **none** — which is correct.

## Security status

Audited this cycle and found sound:

- `trustedClientAddress()` never trusts `X-Forwarded-For`; it requires a platform-verified header
  and fails closed in production when it has none.
- Session tokens are HMAC-signed with `issuedAt` inside the signed payload, so renewal cannot
  extend the absolute ceiling.
- Login enforces origin, content-type, body size, throttle-unavailable → 503, and a constant
  delay on failure so the response is not an oracle.
- Model weights are hash-checked before any frame is scored through them.
- Video-event dedup is atomic across instances: a `dedup_key` unique index plus
  `ON CONFLICT DO NOTHING`, not a per-process lock. The in-process queue is only an optimisation.

Fixed this cycle: CSRF defence-in-depth on nine mutating routes; a widened secret scanner; the
manifest/asset CI gate. See `## Active work`.

Known and accepted: there is **no server-side session revocation**. Logout clears the cookie, but a
token already copied out of the browser stays valid until it expires (≤ 30 min). Evaluated in
`docs/adr/0001-session-revocation.md`, which recommends staying stateless and explains why: the
database adapter cannot run in middleware, and a revocation check that fails closed — as the
project rules require — turns a Turso blip into an authentication outage on a live monitoring
dashboard. **Break-glass revocation today is rotating `VISIONAI_SESSION_SECRET`; rotating
`VISIONAI_PASSWORD_HASH` alone does not end live sessions.** The ADR carries the session-epoch
design for when that trade is accepted.

Also accepted for this pass: the current production CSP still permits `'unsafe-inline'` for
styles. Removing it safely requires a nonce/hash migration across framework and application
styles; it was not disguised as a one-line hardening change.

## Camera reliability

`app/rtsp-stream.ts` reconnects on a tiered backoff of `[500, 1500, 4000, 9000]` ms — four attempts
over ~15 s, finite on purpose, and the budget resets once frames flow again. No retry storm. States
are `starting | playing | reconnecting | stopped | failed`. FFmpeg is spawned with an argument
array and no shell, so there is no command-injection path.

**Not verified:** none of this has been soak-tested against physical hardware. See blockers.

## Known blockers

1. **No real CCTV footage** — blocks the golden set, hard-negative mining, and every honest
   accuracy claim. Needs recordings from the actual deployment cameras.
2. **No physical camera for soak testing** — blocks multi-hour reliability, reconnect, memory and
   orphan-process verification. Nothing in this repo may claim camera stability until this runs.
3. **No Windows code-signing certificate** — repository has 0 Actions secrets, so
   `WINDOWS_CERTIFICATE` is absent and every build is unsigned. The release workflow already
   refuses to pretend otherwise.
4. **No release has ever been published** (0 releases), so the auto-update chain is untested
   end to end.
5. **Branch protection is plan-blocked**, not permission-blocked. See below.
6. **GPU / VPS capacity** — training work is paused by the user until capacity exists.
7. **POST-FIX AUTHENTICATED CAMERA RETEST: BLOCKED — login required.** An authenticated pre-fix
   run proved that Imou video connected and reproduced the model-loader crash. That crash closed
   Chrome and lost the login session. The fixed deploy is healthy and all authenticated flows pass
   isolated E2E, but camera/model startup on the fixed production build still needs the operator to
   sign in again. The password must not be changed, extracted from a password manager, auth must
   not be disabled, and no test backdoor may be added to work around this.

### Branch protection — MANUAL GITHUB ADMIN ACTION REQUIRED

The account has `admin: true` on the repository, so this is not a permissions problem. Both the
branch-protection API and the rulesets API return:

> `403 — Upgrade to GitHub Pro or make this repository public to enable this feature.`

Private repositories on the free plan cannot have protected branches. There are exactly three ways
forward, and no amount of code changes this:

1. Upgrade to GitHub Pro, then protect `main` with: prevent deletion, prevent force push, require
   status checks `VisionAI CI` and `verify`.
2. Make the repository public and configure the same rules at no cost.
3. Accept it, and rely on CI plus review discipline.

Until one of those happens, `main` can be force-pushed or deleted by anyone with write access.

## Active work (latest audit, 2026-09-21)

| Commit | What |
|---|---|
| `adcb48c` | Pinned the same pnpm 11.24.0 toolchain locally and in CI |
| `b155b2a` | Web test command discovers tests instead of maintaining a brittle hand-written list |
| `1b0ba80`, `669b344` | Deterministic Electron smoke plus a real Windows Actions build/package workflow |
| `504d554` | Extracted the dashboard system panel without changing behaviour |
| `2128abf` | Patched direct dependencies; high-severity audit remains clean |
| `9cb6ce8` | Added bounded, authenticated runtime telemetry and diagnostics snapshots |
| `301f10a` | Added isolated production-style E2E smoke for auth and protected flows |
| `87c97e6` | Added physical-camera soak and Turso backup/restore runbooks plus verification helpers |
| `008cceb` | Removed the corrupt ONNX/WASM proxy fallback and copied model bytes per attempt |
| `29e1632` | Made dashboard startup state, model count and selected source truthful |
| `b8c472b` | Quarantined inference sessions after a non-cancelling timeout |
| `f05b226` | Cleared the final lint warning while keeping evidence thumbnails client-private |

### What production verification could and could not prove

The unauthenticated smoke test passed in full. The **CSRF guard could not be verified from
outside**, and this is a property of the architecture rather than a gap in the testing: the auth
middleware redirects an unauthenticated request to `/login` before any route handler runs, so a
cross-origin `DELETE /api/alerts` returns 307 exactly like a same-origin one. The 403 only appears
to a caller holding a valid session.

Measured against production, all four returning 307: `Origin: https://attacker.example`,
`Origin: https://visionai-vn.vercel.app.attacker.example`, `Origin: not-a-url`, and no Origin at
all. That is correct fail-closed behaviour and is *not* evidence the origin check fired.

The guard is verified by `lib/http/same-origin.test.ts` and the two route-level tests in
`app/api/alerts/route.test.ts`, which run in CI. Confirming it end to end in production needs
login credentials — see blockers.

## Experimental tooling — deployed code, disabled in the production dashboard

### Active Learning / Auto Dataset Collector (Phase 1)

```
Branch:      merged into main and deleted during consolidation
Deployed:    authenticated APIs ship; UI and collector are off by default
Status:      dormant until NEXT_PUBLIC_VISIONAI_ACTIVE_LEARNING=true
Inference:   UNCHANGED — no candidate model is loaded and no alert path uses it
```

The code exists in the production bundle, but stability mode does not mount or call it. Even when
explicitly enabled, it is only a bounded side channel after ordinary inference plus an operator
review surface. No model
asset, threshold, `ModelKey`, `BehaviorKind`, alert decision or Telegram path changed. Automatic
promotion remains impossible, and no candidate model runs in shadow or production.

What it does: after production inference has already decided and alerted, a
side channel grades the frame's `phone` and `knife` detections, and stores the
few worth a human's time as *candidate samples*. An operator then rules Đúng /
Sai / Bỏ qua, and only the ruled rows export.

What it explicitly does **not** do, by construction rather than by convention:

- **No training.** Nothing in the branch trains, fine-tunes or evaluates a model.
- **No model change.** No threshold, manifest entry, decision option or model
  asset is touched. `BehaviorKind` is unchanged.
- **No alert change.** Telegram, alert delivery, intrusion, crowd, camera
  quality, RTSP, Imou, PTZ and voice are all untouched.
- **No pseudo-labels.** A prediction never becomes ground truth. `pending` and
  `ignored` rows are excluded from the export at the store query, not merely
  filtered later; a rejected prediction cannot export as its own label; a bare
  "wrong" with no stated reason resolves to no label and goes to a follow-up
  queue. Enforced by `resolveGroundTruth` in `lib/ai-review/export.ts`, which
  already worked this way and is reused rather than reimplemented.
- **No raw CCTV in Git.** The store holds one bounded inline thumbnail per
  sample, subject to a byte ceiling and dropped first by retention. Clips stay
  on the device that recorded them; the table holds an id and a time window.

| Module | Role |
|---|---|
| `lib/ai-review/candidate.ts` | Domain model; `applyReview` enforces the ground-truth rules |
| `lib/ai-review/sample-selector.ts` | Pure `selectSample()` → `{shouldCollect, reasons, priority}` |
| `lib/ai-review/collection-policy.ts` | Cooldown, dedup key, per-key cap, global cap |
| `lib/ai-review/candidate-store.ts` | `ai_review_candidates` table, dedup index, retention |
| `lib/ai-review/feedback-signals.ts` | Operator rejections → per-camera, per-group signal |
| `lib/ai-review/export.ts` | Extended with `exportReviewedCandidates` |
| `app/active-learning.ts` | Fail-soft browser side channel |
| `app/use-active-learning.ts` | Dashboard state and the three network calls |
| `app/ai-review-panel.tsx` | Presentational review UI |
| `app/api/ai-review/*` | Auth + same-origin + validated + `no-store` + fail-closed |

Selection reasons, and what measures each:

| Reason | Measured from |
|---|---|
| `near_threshold` | \|confidence − threshold\| ≤ 0.08 |
| `low_confidence` | confidence ≤ 0.35, independent of where the threshold sits |
| `model_disagreement` | >1 distinct label among *candidate* boxes overlapping ≥ 0.6 |
| `small_object` | box area ≤ 0.4% of the frame |
| `occluded_object` | ≥ 50% of the box covered by another *candidate* box |
| `user_false_alarm` | an operator rejected this camera+group within 2 minutes |
| `repeated_false_positive` | ≥ 2 rejections of this camera+group within 6 hours |
| `transient_object` | **never fires** — no temporal tracker for unlabelled objects |
| `abnormal_posture` | **never fires** — no abnormal-posture model is loaded |
| `poor_lighting` | `too-dark` / `overexposed` — but **never fires**: a compromised frame carries no detections |

**Seven of the ten fire in the dashboard wiring.** The selector supports all ten
and is tested on all ten; three remain unreachable, for reasons worth stating
rather than leaving to be discovered:

- `poor_lighting` — `app/page.tsx` reaches the collector only on the healthy
  frame path. A frame whose quality is compromised returns earlier and carries
  no detections at all (`people: [], phones: [], knives: []`), so there is
  nothing to collect from it. This is correct, not a gap: noise in a dark or
  glared frame must not become a dataset sample either.
- `transient_object` and `abnormal_posture` — nothing in this repository
  measures either.

### Operator feedback (`lib/ai-review/feedback-signals.ts`)

`user_false_alarm` and `repeated_false_positive` are fed from the alert history,
which closes the loop the rest of the pipeline was built for: an operator
pressing "sai" on a knife alert is the most informative event in the system —
it says the production model is wrong *now, on this camera, in this lighting* —
and until this module existed that verdict reached the alert store and stopped.

The join is the awkward part. Alerts are labelled with behaviour sentences
("Nguy hiểm: người #3 đang cầm dao") and candidates with detection classes
("Dao", "cell phone"); the two vocabularies never meet. A rejection is therefore
mapped to the **detection group** whose output produced the behaviour —
`knife_holder` → knife, `sitting_phone` → phone — which is the coarsest join
that is actually true. `intrusion` and `crowd` are person-count rules and this
collector does not sample people, so they map to nothing rather than being
forced onto some group.

- Scoped per camera. A knife false positive in a dim stairwell says nothing
  about a lit lobby, and pooling would let one bad install flood every other
  camera's queue.
- Two windows: 6 hours for "this camera keeps crying wolf" and 2 minutes for
  "the frames arriving now are the same mistake".
- Only a `wrong` verdict counts. `unsure` is not a rejection — an operator who
  could not tell has not said the model was mistaken.
- Records restored from the server carry no `evidence.behavior`, so the
  behaviour is recovered from the alert label. That matcher is verified against
  labels a real `evaluateFrame` run produces, not against a copy of the
  templates, so rewording an alert fails a test instead of silently returning
  null for ever.

Nothing here is ground truth: a rejected alert says the alert was wrong, not
what was in the frame. It only decides what to look at more closely.

Two geometry bugs were found and fixed after the first push, both of
which had made the collector behave close to the thing it exists to prevent:
person boxes were being read as rival claims and as occlusion for the objects
they contain, and the per-object dedup key contained the box position, so one
untracked knife drifting across the frame collected 40 samples in thirty
seconds instead of 2. Both are covered by regression tests.

### Phase 2 — Continual learning pipeline (merged tooling, still experimental)

```
Status:      pipeline built and unit-tested; NEVER RUN on real training hardware
Auto-train:  allowed by design, gated, and never executed here
Auto-promote: NOT IMPLEMENTED, and refused by the API with a 403
Production:  UNCHANGED — no model asset, threshold or manifest entry was touched
```

The chain now runs: reviewed candidates → dataset builder → immutable dataset
version → training job → candidate registry → offline benchmark → promotion
gate → shadow evaluation → human approval. It stops there. **There is no code
path from any of it to the model the cameras run.**

| Module | Role |
|---|---|
| `lib/ai-review/dataset-builder.ts` | Reviewed candidates → training rows; incident grouping, duplicate suppression, class distribution |
| `lib/ai-review/dataset-version.ts` | Immutable version, manifest, SHA-256 content hash, leakage check |
| `lib/ai-review/candidate-registry.ts` | Training jobs, candidate states, the production-path ban |
| `lib/ai-review/promotion-gate.ts` | Regression rules against production, per camera |
| `lib/ai-review/model-lab-store.ts` | Persists jobs and candidates (decisions, never artifacts) |
| `lib/ai/shadow-evaluation.ts` | Candidate-vs-production comparison, budget-aware sampling |
| `scripts/build-dataset.ts` | `pnpm run ai:dataset:build` |
| `app/model-lab-panel.tsx` + `app/api/model-lab/*` | Comparison UI and its API |
| `training/benchmark.py` | Extended with per-camera slices (additive) |

**The four properties that make this safe to leave running:**

1. **A prediction never becomes ground truth.** `pending` and `ignored` are
   excluded at the store query, not filtered later. A rejected prediction
   becomes a hard negative for its own class or nothing at all — never a
   positive for some other class the reviewer did not name.
2. **A candidate artifact may not be written to `public/models/`.**
   `registerCandidate` rejects the path. That directory is what the browser
   loads and what CI hashes, so a candidate written there would ship to cameras
   on the next deploy with nobody deciding to promote it.
3. **Promotion is not reachable from the application.** `advanceCandidate`
   refuses the transition; only `promoteCandidate` performs it, requiring a
   `humanConfirmed: true` literal, and even then it records a decision and moves
   no bytes. The API returns 403 for any request that asks.
4. **Shadow cannot alert.** `ShadowObservation` holds no function and no
   promise, asserted by `assertNoAlertSideEffects`, and there is no return path
   into the decision engine. Production wins the hardware: above the latency
   ceiling shadow stands down and counts the skip.

**Leakage-safe splits.** The group is the incident — one camera, one tracked
subject, one coarse time window — and whole groups move together. Splits are
assigned by *hashing* the incident key rather than shuffling, so an incident in
`test` for `dataset-v0003` is still in `test` for `dataset-v0004` and the two
versions are comparable. `createDatasetVersion` throws on leakage;
`training/benchmark.py` independently refuses to score a leaking file. Two
layers, because either alone is a single point of failure for every metric the
project produces.

**Anti-forgetting is a parameter, not a default.** `mixBaseRecords` carries the
existing corpus forward beside new camera data and tags every row with its
origin. No ratio is hardcoded — nothing here has measured what the right one is,
so it is recorded on the version and different mixes are meant to be
benchmarked.

**Verified end to end, not only unit-tested.** 90 seeded candidates produced 54
dataset rows (36 pending/ignored correctly excluded); a second build produced
`dataset-v0002` and left `dataset-v0001` untouched; the emitted `records.jsonl`
was scored by the real `training/benchmark.py`, returning `BENCHMARKED` with
`leakage_validation: PASSED`.

**Phase 2 limitations — read before believing any number this produces:**

1. **No training has ever been run.** The job abstraction, registry and gate are
   built and tested; no GPU has executed a single epoch through them. Every
   metric path is exercised with synthetic values only.
2. **No real CCTV footage still.** `containsRealCctv` defaults to false and
   every gate result carries its domain in its own reason string. Nothing here
   may be quoted as a CCTV accuracy result.
3. **No production baseline metrics are wired in.** The panel passes
   `productionMetrics={{}}`, so the comparison column reads "chưa đo" until a
   production benchmark is captured and stored.
4. **Shadow is not wired into the inference loop.** The module, budget and
   comparison are built and tested; `app/page.tsx` does not yet run a second
   model per frame.
5. **The auto-train trigger is not connected to a runner.** It reports whether
   conditions are met; nothing consumes that to start a job.
6. **Thresholds are assumptions, not findings.** Gate tolerances, trigger
   minimums and mix ratios are conservative defaults chosen without data.

**Known limitations of Phase 1:**

1. Clip evidence is referenced but not yet cut for candidates. The schema
   carries `clipId`/`clipStartMs`/`clipEndMs` so video can be added without a
   migration, but today a candidate's evidence is a thumbnail.
2. No anonymisation step exists, so `privacy.anonymized` is always false. The
   API refuses `true` from a client rather than let the flag start lying.
3. Three of the ten selection reasons are unreachable in the dashboard wiring —
   see the table above for which, and why each one is.
4. Only `phone` and `knife` detections become candidates. Person boxes are
   excluded deliberately.
5. Nothing here has been run against real CCTV footage, because there still is
   none — see blockers. The selection thresholds are reasoned, not tuned.
6. One export carries at most 200 accepted plus 200 rejected rows. There is no
   paging; a larger queue needs it before the export is complete.

Verified on merged `main`: `pnpm run test:web` 784 pass / 0 fail · `python -m pytest tests -q`
100 pass / 2 subtests · `lint` 0 errors / 0 warnings · `tsc --noEmit` clean · Vinext and Vercel
builds succeed · eight isolated E2E flows pass · `security:secrets` and `models:verify` pass ·
`pnpm audit --audit-level=high` reports no known vulnerability. Electron compile, typecheck,
configuration tests, doctor, smoke and 10 self-tests pass locally.

## Deferred work

- `app/page.tsx` is **2,432 lines** after the consolidated camera recovery, Active Learning work and stability gates.
  Extracted so far: alert history and evidence
  lightbox (`e0c9db4`), camera controls and the RTSP camera panel (`77d045c`), and the side column
  — system state, capability rules, intrusion zone, Wi-Fi sensing (`64e05aa`).
  The next seams remain the camera lifecycle (`startCamera`/`stopCamera`, HLS, live-edge correction,
  RTSP sessions) and the detection loop (model loading, per-frame inference, decision engine,
  evidence capture). They want separate custom hooks, one at a time with behaviour held constant.
- Runtime telemetry ingest is implemented and deployed. What remains is operational validation:
  watch bounded snapshots from a real multi-hour run and decide retention/alert thresholds from
  evidence instead of defaults.
- A production Turso backup schedule and isolated restore drill are documented but not executed;
  RPO/RTO remain targets, not measured guarantees.
- Fall V3, temporal punch/fight/slap models, general weapon model — all blocked on data.

## Exact next tasks

1. **Obtain real CCTV footage.** Everything AI-shaped is blocked behind this.
2. **Soak-test one physical camera** for several hours across Wi-Fi drop, camera restart, app
   restart and FFmpeg kill with `docs/operations/physical-camera-soak.md`; record RAM, CPU,
   process count, duplicate events and recovery time.
3. **Sign in and repeat the production camera/model smoke** on the fixed deployment; confirm the
   published model count advances and Chrome remains alive.
4. **Run an isolated Turso restore drill** using `docs/operations/turso-backup-restore.md`.
5. **Decide branch protection** — pick one of the three options above.
6. **Continue `app/page.tsx` extraction** — the panels are out; the camera lifecycle and the
   detection loop are next, as hooks.
7. Leave Fall V2 alone until there is CCTV-domain evaluation data.
