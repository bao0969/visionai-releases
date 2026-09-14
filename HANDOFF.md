# VisionAI — Production Hardening coordination board

> **STATUS NOTE — 2026-09-14:** this coordination board is historical. `main` advanced
> beyond the hashes below; both `VisionAI CI` and `verify` were green on `36733b5`
> after the CI dependency fix. Production login throttling now fails closed with
> HTTP 503 when the shared Turso ledger is unavailable; it does **not** silently
> fall back to a per-instance limiter on Vercel. Use current Git/Actions state as
> the source of truth for HEAD and CI, not the frozen hashes in this board.

Current state of two agents working in parallel. Not a chat log: each side edits
only its own section plus the status of tasks it owns, and a conflict is resolved
by keeping both sides, never by deleting the other's section.

The CCTV accuracy pilot handoff that used to be the top of this file starts at
"VisionAI CCTV Accuracy Pilot" below and is unchanged.

## CURRENT BASELINE

```
branch: fix/camera-reliability
HEAD:   caec79d
main:   011bc30
```

## CODEX_ACTIVE

```
Task:        (Codex to fill in)
Last commit: 011bc30 security: harden VisionAI against secret and camera credential exposure (on main)
Files:       app/vision.ts, Offline Electron, app/page.tsx refactor, model-session follow-up
```

Claude does not edit `app/vision.ts` while this stands.

## CLAUDE_ACTIVE

```
Task:        (none - picking next READY)
Last commit: caec79d fix: reconcile credential redaction with main's stricter FFmpeg policy
Files:       .github/**, lib/auth/**, lib/db/**, lib/video-search/**, lib/redact.ts,
             app/api/**, app/rtsp-stream.ts, electron/stream-sessions.ts, electron/rtsp.ts
```

## DONE

| Task | Owner | Commit |
| --- | --- | --- |
| ONNX session released when probe fails | Claude | `d6c67b6` |
| Failed worker session released before CPU fallback | Codex | `96ee45d` |
| Unavailable store answers 503, not a bare 500 | Claude | `a525ad6` |
| Sessions freed on unmount and on a cancelled load | Claude | `c67c823` |
| A - CI / release gates | Claude | `a011e64` |
| C - Distributed login rate limit | Claude | `691a425` |
| D - Distributed event dedup | Claude | `f370961` |
| L - Security audit: credentials out of error messages | Claude | `0d735bf` |
| F - Evidence storage ceilings | Claude | `fd2bb09` |
| J - Camera soak / chaos + the two leaks it found | Claude | `044ffdd` |
| Cross-audit T1 - credentials redacted at every boundary (ONVIF, audio, IPC) | Claude | `a634d46` |
| Cross-audit T2 - Telegram failures classified, token never forwarded | Claude | `f08aec9` |
| Cross-audit T3 - one race-safe migration helper; voice-store stopped swallowing | Claude | `9fe6655` |
| Cross-audit T4 - lifecycle invariants asserted directly | Claude | `e5c3b48` |
| Throttling - production may not silently downgrade to per-process | Claude | `0e4b6f6` |
| G - clip buffer core | Claude | `c7bb9fc` |
| G - stream capture + clip indexing in the alert path | Claude | `43a564d` |
| G - dashboard records, attaches and saves clips | Claude | `db3e6f0` |
| I - performance budget + regression gate | Claude | `7391dcf` |
| K - Windows packaging, signing hooks, update check | Claude | `1b7e8b0` |
| Rebase onto main + reconcile the two security approaches | Claude | `caec79d` |

## REVIEW

| Task | Owner | Reviewer | Verdict |
| --- | --- | --- | --- |
| `96ee45d` worker session lifecycle | Codex | Claude | PASS - all four exit paths checked |
| `a011e64` … `044ffdd` (six workstreams) | Claude | Codex | awaiting |
| `a634d46` … `0e4b6f6` (cross-audit remediation) | Claude | Codex | awaiting |
| `c7bb9fc`, `43a564d`, `db3e6f0` (event clip buffer, end to end) | Claude | Codex | awaiting |
| `7391dcf` (perf budget + gate) | Claude | Codex | awaiting |
| `1b7e8b0` (Windows release) | Claude | Codex | awaiting |
| `caec79d` (rebase reconciliation - changes main's describeFailure decision nowhere, but merges two security approaches) | Claude | Codex | awaiting |

## READY

No owner. Conflict risk is against `app/vision.ts` / `app/page.tsx`.

| Task | Priority | Conflict | Note |
| --- | --- | --- | --- |
| H - Pose shadow mode -> benchmark | P2 | low | harness exists, candidate model does not. `DATA_GAP` |
| E - `app/page.tsx` refactor | P1 | HIGH | leave to whoever owns page.tsx |

## BLOCKED

| Task | Reason |
| --- | --- |
| `electron selftest` | Electron binary will not launch here; 317-char path exceeds MAX_PATH |
| Accuracy on real CCTV | No footage in the repo - `DATA_GAP`, see the pilot handoff below |
| Vercel persistence/auth unavailable | Needs `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` set in Vercel by the account owner. Alerts/video events and production login throttling fail closed with HTTP 503 until the shared store is configured |
| A Windows installer actually produced | The packaging config is schema-checked but no .exe was built. Needs Windows with NSIS and the Electron binary, which would not download here. Run the `release` workflow, or `pnpm --dir electron run pack` on a Windows machine |
| Code signing | No certificate exists. Until `WINDOWS_CERTIFICATE` + `WINDOWS_CERTIFICATE_PASSWORD` are set, releases are unsigned: SmartScreen warns, and auto-update cannot install them because electron-updater verifies signatures |
| Update download / install path | Operator download/install prompts and six-hour checks are wired; end-to-end runtime validation still needs a signed, published release |
| Application icon | None configured, so the installer would carry the default Electron icon. Needs a 256x256 .ico in `electron/build/` |
| Perf budget ceilings checked against a real run | The p95 ceilings are set from typical CPU-backend timings, not from a measured session on this hardware. One real run with a camera would confirm or move them |
| Clip playback verified on a real camera | The clip path is unit-tested end to end but no real RTSP camera has been streamed through it here. Needs one run against a real camera, saving a clip and opening the file |
| `electron selftest` (retried at `0e4b6f6`) | Still UNVERIFIED. The Electron binary is not installed here and downloading it did not finish inside the timeout |

## LAST FULL VERIFICATION

Run by Claude at `caec79d`, rebased onto main `011bc30`, on this machine:

```
pnpm test:web                            464 passed, 0 failed
pnpm exec tsc --noEmit                   clean
pnpm lint                                0 errors, 3 pre-existing <img> warnings
pnpm build:vercel                        ok
pnpm --dir electron run compile          ok
pnpm --dir electron run typecheck:tests  ok
python -m pytest tests -q                92 passed, 2 subtests passed
pnpm run security:secrets                passed (362 tracked files)
```

Historical note: that workflow was later executed successfully on GitHub Actions; see current Actions runs for the latest result.

---

# VisionAI CCTV Accuracy Pilot — HANDOFF

Crash-recovery state for the autonomous CCTV accuracy pilot milestone. For
the earlier (separate, completed) knife-model *training* run, see
`HANDOFF_TRAINING.md` — that milestone is finished and this file does not
duplicate it.

## ⚠ RETRACTION 2026-09-11 — the knife benchmark was leaked, not benchmarked

Everything below this block that calls knife **BENCHMARKED** (precision 1.000,
recall 0.914, F1 0.955) is **withdrawn**. Those images were in the model's own
training set.

- `public/models/knife/model.onnx` ≡ `runs/detect/training/runs/knife-v1/weights/best.onnx`
  by SHA-256 — the model fitted on `datasets/yolo-knife/`.
- `datasets/yolo-knife/` was built partly from the same 114-image Simuletic
  sample used as the golden set. 99/114 images are byte-identical.
- Scored samples that were in training: **final_test 35/39**, validation 32/37,
  development 32/38. Four genuinely unseen images in the locked split.

The split-integrity check (`validate_dataset`) only ever compared the golden set
*to itself*. Filenames differ (`Knife_scenario_1.png` → `cctv-<hash>.png`), so
only content hashing exposes it.

Fixed: `training/evaluate_golden_cctv.py` now hashes each scored sample against
`datasets/yolo-knife/images` by default and returns status `LEAKED` (exit 2)
rather than `BENCHMARKED`. `tests/test_training_leakage.py` covers it. All three
`reports/knife-synthetic-*-evaluation.json` were regenerated and now carry
`status: LEAKED` plus a `training_leakage` block naming every compromised
sample.

**Knife is a DATA_GAP.** It joins posture and phone. The cheapest way out does
not need new footage: Open Images has unused `Knife`/`Kitchen knife`
annotations that are absent from `datasets/yolo-knife/`.

Do not re-mark knife BENCHMARKED on any set that fails the leakage check.

## STATUS: BLOCKED — waiting on real CCTV video from user

Last updated: 2026-09-04 (Hermes, hermes-main, this session — second pass)

**This pass's finding:** user asked to continue the REAL CCTV GOLDEN SET
milestone ("video CCTV thật mà tôi vừa thêm vào repo/workspace"), but a
full workspace audit (repo, `%USERPROFILE%` incl. Downloads/Documents/
Pictures/Videos/Desktop/OneDrive, and the two dataset-collector zip kits in
Downloads) found **zero new real CCTV video files**. `datasets/camera-real/
raw/<class>/` — the exact intake folder this repo's own tooling expects
real footage in — is present with all 14 taxonomy class subfolders but
contains only `.gitkeep` in every one, still empty. `datasets/
DOWNLOAD_STATE.json` confirms the last automated collection run (28/08)
only ever fetched KTH (action-recognition AVI, not CCTV), AVA v2.2
(annotation CSVs only, no video), and Open Images (annotation CSVs only).
No code was changed this pass; no data was fabricated; asked the user via
clarify_ide where the real footage is and got no reply within the time
limit — recorded here instead of guessing.

## CURRENT TASK

Autonomous CCTV accuracy pilot: discover local footage, run the existing
ingest/predict/split/evaluate toolchain against it using only independent
(non-model-derived) ground truth, and report real metrics or an honest
DATA_GAP — for posture, phone_use, and knife.

## CURRENT HEAD

`47d7fb0fb657c4bc864a6474536a7c6b8db94b61`

## BRANCH

`main`

## WORKING TREE

clean (verified via `git status --short` — no output)

## UNCOMMITTED FILES

none

## LAST SAFE COMMIT

`47d7fb0` — docs(reports): autonomous CCTV pilot results — knife
BENCHMARKED, posture/phone DATA_GAP. This is also the current HEAD; all work
from this session is committed.

## COMPLETED

- Resumed correctly from a provider-interrupted prior session: verified
  actual HEAD (`2c6ac33f`) and uncommitted state before doing anything, per
  the resume protocol.
- Fixed `training/ingest_cctv.py`: candidate output was silently
  **overwritten** every run instead of accumulated (`"w"` → `"a"` mode).
  Commit `3f1e475`.
- Fixed `training/capture_predictions.py`: knife inference used
  `imgsz=640` but the production knife ONNX model requires `inputSize: 512`
  per `public/models/manifest.json` — every prediction call was crashing.
  Fixed to match production exactly. Commit `3f1e475`.
- Discovered and worked around a local environment gap: `onnxruntime`
  failed to import (DLL load failure) until Microsoft VC++ Redistributable
  was installed (`winget install --id Microsoft.VCRedist.2015+.x64 -e`).
  Environment-only, not a repo change.
- Evaluated **KTH action-recognition clips** as a candidate posture data
  source and **rejected them**: wrong domain (lab footage, not CCTV), no
  standing/sitting ground truth (KTH labels are action categories), and
  the interrupted prior session's auto-generated candidate metadata for
  them was misleading (`provenance.source: "user-supplied target-camera
  footage"` — untrue). Deleted rather than carried forward.
- Built and ran a full independent-ground-truth pipeline for **knife**
  against `datasets/external/cctv-knife/Knife_Dataset/` (114 Simuletic
  synthetic CCTV-style images, CC-BY-4.0, ground truth from the dataset's
  own official YOLO annotations — never touched by our production model):
  ingest → predict (production `public/models/knife/model.onnx`,
  threshold 0.45) → split (by video/session, leakage-checked) → evaluate.
  **Result (locked final_test, 39 samples): precision 1.000, recall 0.914,
  F1 0.955, 0 false positives.** Full numbers in
  `reports/knife-synthetic-*-evaluation.json`; errors in
  `reports/knife-synthetic-*-errors.jsonl`. Commit `47d7fb0`.
- Built `training/offline_coco_adapter.py`: an evaluation-only Python CLI
  that replicates `app/vision.ts`'s exact browser-only posture/phone
  inference math (same letterbox/normalize/decode, same manifest-override
  thresholds: person@0.30 for posture, person+cell_phone@0.22 for phone,
  same `inferCoarsePosture()` box-ratio heuristic) — needed because
  production posture/phone inference has zero server-side/CLI entry point.
  Does not touch production code/model/thresholds. Verified against a real
  video frame. Commit `aa8b0d0`.
- Confirmed via search: **no phone-use footage/dataset exists anywhere
  locally** (repo or `C:\Users\DP-IT\Downloads`). Confirmed real
  posture/phone-use ground truth data does not exist locally either.
- Wrote full pilot report: `reports/cctv-accuracy-pilot-20260904.md`
  (data sources, fixes, results table, minimal human-review queue,
  test/build verification). Commit `47d7fb0`.
- Verification: Python 47/47 pass (`PYTHONPATH=. python -m unittest
  discover -s tests -p "test_*.py"`), web 156/156 pass (`pnpm run
  test:web`), `npx tsc --noEmit` clean. Build not re-run (no `app/`/`lib/`
  production code changed this session).
- Secret scan of all new/modified files: none found.

## CURRENTLY IN PROGRESS

Nothing — this pass of the milestone is complete and reported to the user
(see FINAL RESPONSE FORMAT delivered this session). Not touching anything
further unless asked.

## LAST VERIFIED RESULTS

- Python tests: 47/47 pass.
- Web tests: 156/156 pass.
- TypeScript: clean, no errors.
- Knife final_test: TP 32, FP 0, FN 3, precision 1.000, recall 0.914,
  F1 0.955 (39 samples, threshold 0.45, IoU match 0.5).
- Knife development split: TP 28, FP 2, FN 4 (38 samples, at threshold
  0.45; also swept 0.3/0.6, see JSON report).
- Knife validation split: see
  `reports/knife-synthetic-val-evaluation.json`.
- Hard-case mining: 9 total errors across all 3 splits, 100% false
  negatives (missed detections), 0 false positives.

## DATA STATE

- `datasets/external/cctv-knife/Knife_Dataset/` — source images/labels,
  tracked in git (small, licensed sample dataset).
- `datasets/golden-cctv/knife-synthetic-manifest.jsonl` — reviewed
  manifest generated from the above (114 records, gitignored, regenerable
  from the source dataset — see reproduction command below).
- `datasets/golden-cctv/knife-synthetic-with-predictions.jsonl` —
  predictions joined in (gitignored, regenerable).
- `datasets/golden-cctv/knife-synthetic-final.jsonl` — final split-assigned
  manifest actually scored (gitignored, regenerable; split policy=video,
  ratios 0.34/0.33/0.33, seed 42).
- `reports/knife-synthetic-{dev,val,final-test}-evaluation.json` and
  matching `-errors.jsonl` — **committed**, these are the durable evidence.
- No posture/phone manifests exist (no eligible source data).
- Stale/incorrect KTH-derived `datasets/golden-cctv/candidates.jsonl` and
  `knife-dataset-candidates.jsonl` from the interrupted prior session were
  deleted (never committed, gitignored, safe).

### Reproduction command for the knife manifest (if regeneration is ever needed)

The manifest-building step used an inline script (not saved as a file) to
convert `Knife_Dataset`'s YOLO labels into the golden-cctv schema — ground
truth from class_id==1 boxes only, image size 916x1358, session_id/video_id
both set to the per-image stem (each synthetic scenario is independent, no
real multi-frame video). If this needs to be redone, treat
`reports/cctv-accuracy-pilot-20260904.md`'s "New tooling added" /"Results"
sections as the spec, or ask before re-deriving — do not re-guess the
class_id mapping (1=knife, 0=person, confirmed from
`datasets/external/cctv-knife/README.md`).

## PROCESSES

None running. No training, no background inference, nothing to reattach to.

## DECISIONS ALREADY MADE

- KTH action-recognition dataset is **not** valid posture/phone pilot data
  — do not reintroduce it for that purpose without new, real
  standing/sitting ground truth.
- Model predictions must never be used as ground truth (already enforced by
  `evaluate_golden_cctv.py`'s `review.status == "approved"` + independent
  `provenance` requirements — do not weaken this).
- `training/offline_coco_adapter.py` intentionally does not reproduce
  `classifyPhoneUse()`'s phone-to-person association — do not silently add
  a guessed association; either port it faithfully with tests, or keep
  flagging `needs_association_review`.
- Knife final_test threshold (0.45) is locked to match the shipped
  production threshold in `public/models/manifest.json` — do not sweep it
  against final_test; sweeps are development/validation only
  (`evaluate_golden_cctv.py` already enforces this).

## DO NOT REDO

- Do not re-ingest KTH clips for posture/phone.
- Do not re-run knife evaluation from scratch — the committed
  `reports/knife-synthetic-*` JSON/JSONL are the accepted, verified result
  for this dataset. Only regenerate if the underlying dataset or production
  knife model/threshold changes.
- Do not reinstall VC++ Redistributable — already present on this machine.
- Do not re-run the full Python/web/tsc verification for zero-diff
  no-ops — only re-run what's relevant to a new change.

## NEXT EXACT ACTION

**Waiting on the user.** Real CCTV footage must be placed in
`datasets/camera-real/raw/<class>/` (class = one of: bending,
calling_phone, fighting, hard-negatives, holding_weapon, normal, punching,
running, sitting, sitting_down, slapping, standing, standing_up,
using_phone, walking — matching the existing taxonomy in that directory).
Once footage is present:

1. Re-run the audit: `find datasets/camera-real/raw -type f ! -name
   ".gitkeep"` to confirm what landed and in which class folders.
2. `training/ingest_cctv.py` against the new files → candidate manifest.
3. `training/annotate_cctv.py` — human review is mandatory before any
   evaluation; do not skip.
4. `training/capture_predictions.py` (production models: knife @
   `public/models/knife/model.onnx` imgsz=512 conf=0.45; posture/phone via
   `training/offline_coco_adapter.py`, thresholds 0.30/0.22 per
   `public/models/manifest.json` — recheck this file first in case it
   changed).
5. `training/assign_splits.py --policy video` (or session/camera field,
   whichever the real footage's metadata actually supports — check before
   assuming `video` works the same way).
6. `training/evaluate_golden_cctv.py` per split, per behavior.
7. Report per the format the user specified (STATUS / DATASET SUMMARY /
   GROUND-TRUTH STATUS / POSTURE RESULTS / PHONE_USE RESULTS / KNIFE
   RESULTS / FAILURE ANALYSIS / PRODUCTION READINESS / COMMITS / FINAL
   HEAD / NEXT ACTION), broken out per class/camera/session as data allows.

If the user instead confirms KTH/synthetic-only data should be used to
continue the pipeline (not real CCTV), that is a deliberate scope change —
get explicit confirmation first, then clearly label all resulting metrics
as non-CCTV-domain in every report artifact, per constraint #10 (no
production-ready claim without sufficient real ground truth).

## BLOCKERS

- **NO_TRUSTED_GROUND_TRUTH for posture and phone_use** — no real CCTV
  footage with independent standing/sitting or phone-use labels exists
  anywhere locally. This is a genuine external data blocker, not a code or
  tooling gap. Minimal review queue spec is in
  `reports/cctv-accuracy-pilot-20260904.md` under "Minimal human review
  queue still required."
- Real-camera (vs. synthetic) validation of the knife detector remains
  open — same category of blocker, lower priority since a real metric
  already exists on synthetic-but-CCTV-styled data.

## IMPORTANT PATHS

- `reports/cctv-accuracy-pilot-20260904.md` — full pilot report (read this
  first for narrative context).
- `reports/knife-synthetic-{dev,val,final-test}-evaluation.json` /
  `-errors.jsonl` — the actual evidence.
- `training/offline_coco_adapter.py` — offline posture/phone inference
  replica, ready for future use.
- `training/ingest_cctv.py`, `training/annotate_cctv.py`,
  `training/capture_predictions.py`, `training/assign_splits.py`,
  `training/evaluate_golden_cctv.py` — the full pilot toolchain (all
  pre-existing except the two bugfixes above).
- `datasets/golden-cctv/schema.json` — the manifest schema contract.
- `public/models/manifest.json` — source of truth for production model
  thresholds/input sizes; always cross-check against this before writing
  any offline evaluation tooling.
- `HANDOFF_TRAINING.md` — separate, completed knife-model *training*
  milestone; not this pilot.
