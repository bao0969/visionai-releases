# VisionAI Project Status

**This file is the source of truth.** `CURRENT_STATUS.md`, `HANDOFF.md`, `HANDOFF_TRAINING.md`
and everything under `reports/` are history. Where they disagree with this file, this file wins;
where this file is silent, verify against Git, GitHub Actions and production before believing them.

Every line below was verified against the repository, the live deployment or the GitHub API on the
date given. Nothing here is carried over from an earlier document on trust. Where something could
not be verified, it says so instead of guessing.

```
Last verified:   2026-09-17
Main HEAD:       e5e8fbcf32559918a14983cfee91e99aaf2514c4
Production SHA:  e5e8fbcf3255                              (GET /api/health)
Production URL:  https://visionai-vn.vercel.app
Deployment:      IN SYNC — production matches origin/main
CI:              green on e5e8fbc — VisionAI CI ✅ · verify ✅
```

The audit commits were fast-forwarded onto `main` (no force push, no rebase; `origin/main` was a
strict ancestor). Both workflows were watched to completion rather than assumed from a successful
push, and the two new gates were confirmed to have actually executed:

- `verify → web → Model manifest matches shipped assets` — success
- `VisionAI CI → web → Model manifest matches shipped assets` — success
- `VisionAI CI → security → Reject committed secrets and credentialed URLs` — success

## How this was verified

| Claim | Method |
|---|---|
| Production SHA | `GET /api/health` → `commit: "e5e8fbcf3255"` |
| Deploy smoke | `/` → 307 `/login`; `/login` → 200; CSP/HSTS/COOP/COEP/CORP/XFO all present |
| Protected APIs fail closed | unauthenticated `GET`+`POST` on alerts, video-events/ingest, video-search, voice/settings → **307 `/login`**; `/api/auth/session` → 401 |
| Database live | same response → `database: "ok"`, `backend: "turso"` |
| CI green | GitHub Actions API, runs for `e5e8fbc`; the new gate steps confirmed to have run, not just the workflow conclusion |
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
  Reports shape and state, never values; metrics the server cannot observe are named as such.
- Strong response headers: CSP, HSTS preload, COOP/COEP/CORP, `frame-ancestors 'none'`,
  `no-store` on every authenticated response.

## Shadow features

**None.** No model currently runs in shadow mode. Fall V2 is not wired into the application at all
(see below) — "shadow" would overstate it.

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
7. **AUTHENTICATED PRODUCTION SMOKE TEST: BLOCKED — credentials required.** There is no production
   login password available to this workstream. The logged-in paths — alerts read/write, video
   event ingest, search returning a just-written event, voice settings, and the CSRF guard's 403 —
   are therefore unverified against production. They pass in CI against the same code.
   The password must not be changed, auth must not be disabled, and no test backdoor may be added
   to work around this.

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

## Active work (this audit, 2026-09-17)

| Commit | What |
|---|---|
| `62ffbf1` | Model manifest gated against shipped assets in CI; COCO class list made explicit |
| `f6b576a` | Secret scanner widened to JWT/Turso, database URLs, Supabase, Slack, Google, Stripe, camera credentials |
| `72e2148` | Same-origin check on nine mutating API routes |
| `f516a02` | This document and `FEATURE_MATRIX.md` |
| `61c2cbd` | Recorded the first verified deployment |
| `f34ffe4` | `/api/diagnostics` (authenticated) and ADR 0001 on session revocation |
| `e0c9db4` | First `app/page.tsx` extraction — alert history and evidence lightbox |
| `e5e8fbc` | Diagnostics test fixture no longer trips the secret scanner |
| `921e9e4` | Recorded diagnostics, ADR 0001 and refactor progress |
| `77d045c` | Second `app/page.tsx` extraction — camera controls and RTSP camera panel |
| `64e05aa` | Third `app/page.tsx` extraction — the side column panels |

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

## Deferred work

- `app/page.tsx` is **2,001 lines**, down from 2,263. Extracted so far: alert history and evidence
  lightbox (`e0c9db4`), camera controls and the RTSP camera panel (`77d045c`), and the side column
  — system state, capability rules, intrusion zone, Wi-Fi sensing (`64e05aa`).
  The markup is now largely done: only about 165 of those lines are JSX, and what remains inline is
  the camera stage itself (video, canvas, placeholder, status overlay), which is small and bound to
  `videoRef`/`canvasRef`.
  The next seam is therefore not another panel. The remaining ~1,830 lines are logic, and it splits
  in two: the camera lifecycle (`startCamera`/`stopCamera`, HLS, live-edge correction, RTSP
  sessions) and the detection loop (model loading, per-frame inference, decision engine, evidence
  capture). Those want custom hooks, not presentational components, and each is a larger and
  riskier step than the panels were — take one at a time, behaviour unchanged, and keep proving it
  by diffing the moved code rather than asserting it.
- Server-side telemetry ingest, so `/api/diagnostics` can report camera state, inference latency,
  dropped frames and RTSP reconnect counts. Today it names each as unobservable and says why.
- Fall V3, temporal punch/fight/slap models, general weapon model — all blocked on data.

## Exact next tasks

1. **Obtain real CCTV footage.** Everything AI-shaped is blocked behind this.
2. **Soak-test one physical camera** for several hours across Wi-Fi drop, camera restart, app
   restart and FFmpeg kill; record RAM, CPU, process count, duplicate events and recovery time.
3. **Decide branch protection** — pick one of the three options above.
4. **Continue `app/page.tsx` extraction** — the panels are out; the camera lifecycle and the
   detection loop are next, as hooks.
5. Leave Fall V2 alone until there is CCTV-domain evaluation data.
