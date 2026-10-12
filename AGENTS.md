# VisionAI project rules

Before doing repository work, read `PROJECT_STATUS.md`. It is the source of truth, and `FEATURE_MATRIX.md` records what each feature actually has behind it. `CURRENT_STATUS.md`, `HANDOFF.md`, `HANDOFF_TRAINING.md` and everything under `reports/` are historical context and may contain stale branches, SHAs, blockers, and deployment state.

- Work on `main` only unless the user explicitly requests another branch. Do not create temporary or agent-named branches.
- Production URL is `https://visionai-vn.vercel.app`.
- Never print, commit, expose, or move server secrets into browser code. This includes Turso, session, Imou, Telegram, and camera credentials.
- Do not weaken production database fail-closed behavior, auth/rate-limit controls, secret redaction, or Electron credential protection to make a test pass.
- The user resumed public-data knife training on 2026-10-12: offline internet/Git data and local CPU training are authorized without a VPS. Follow `docs/public-knife-training.md`; this effort uses no new Imou capture. A trained candidate still needs measured comparison before production promotion.
- Before declaring work complete, run the relevant tests/typecheck/lint/build and check current GitHub Actions state.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
