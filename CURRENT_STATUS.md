# VisionAI — Current Status

> **SUPERSEDED.** `PROJECT_STATUS.md` is the source of truth, verified 2026-09-17.
> This file is kept as history. Do not trust its branches, SHAs, blockers or deployment
> state without checking Git, GitHub Actions and production first.

This file is the current operational source of truth for agents working on the repository. `HANDOFF.md` and `HANDOFF_TRAINING.md` contain historical context; do not treat old branch names, old SHAs, or old blockers in those files as current without checking Git and Actions first.

## Current production baseline

- Repository: `bao0969/du-an`
- Source-of-truth branch: `main`
- Production URL: `https://visionai-vn.vercel.app`
- Persistent database: Turso database `visionai-prod`
- Turso production persistence was verified on 2026-09-14 with real write/read from separate clients and shared login-throttle state across serverless invocations.
- `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` are production secrets. Never print, commit, expose to browser code, or copy them into reports.
- Production must fail closed when the shared database is unavailable. Do not restore a local-SQLite fallback on Vercel.
- Browser production source maps are explicitly disabled and security headers are configured in `next.config.ts`.

## Development rules

1. Work on `main` only unless the user explicitly requests another branch. Do not create temporary or agent-named branches.
2. Before changing code, check current `origin/main`, working tree state, GitHub Actions, and this file.
3. Run the relevant test/typecheck/lint/build gates before calling work complete.
4. Do not weaken authentication, origin checks, rate limiting, database fail-closed behavior, secret redaction, or Electron credential handling to make a test/deploy pass.
5. The data/training/model-accuracy workstream is paused until the user has a suitable VPS. Do not spend time downloading datasets, retraining models, or changing production model thresholds unless the user explicitly resumes that workstream.
6. Retain remote branches with unmerged data/training work until that workstream resumes. Do not merge them merely to make the branch list shorter.

## Stabilization plan

### Completed / in place

- Shared Turso persistence for alerts, login throttling, video events/search, and voice storage.
- Turso compatibility doctor uses the real production migrations.
- Secret scan in CI.
- VisionAI CI and full verify workflows.
- Production security headers and browser source maps disabled.
- Server-side redaction for database/Turso failure logs.
- Electron RTSP/ONVIF hardening, credential redaction, updater prompts, and package-config validation.
- `/api/health` readiness probe performs a real database round trip and returns only coarse status plus a short build SHA.

### Next after Vercel quota is available

- Deploy the current `main` HEAD to Vercel.
- Log in to production and HTTP-smoke-test authenticated `/api/alerts`, `/api/video-events/*`, and `/api/video-search` end to end.
- Confirm `/api/health` reports `status: ok`, `database: ok`, and `backend: turso` on production.
- Confirm the deployed short commit SHA matches current `main`.

### Administrative tasks not changeable from the current GitHub connector

- Protect `main` against deletion/force-push and, if desired, require CI checks.
- Update repository homepage metadata if it still points at an old Vercel domain.

### Windows release work still pending

- Produce and install a real Windows `.exe` on a normal Windows path.
- Add final application icon/branding.
- Configure a Windows code-signing certificate.
- Validate signed GitHub Release auto-update end to end.
- Run a real RTSP camera soak/clip playback test on hardware.

### Deferred until VPS/data phase resumes

- New real-CCTV dataset collection and labeling.
- Model training/retraining.
- Golden-set accuracy promotion decisions.
- Pose/interaction teacher experiments and temporal-action training branches.

## Deployment note

As of 2026-09-14, recent Git pushes may not deploy immediately because the Vercel account hit its deployment/build rate limit. A Vercel rate-limit failure is not evidence of a code failure. Check GitHub Actions separately, then redeploy the current `main` HEAD after the limit clears.
