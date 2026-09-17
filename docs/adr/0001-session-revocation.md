# ADR 0001 — Server-side session revocation

- **Status:** Proposed. Not implemented. Needs one decision from the operator (see *Decision required*).
- **Date:** 2026-09-17
- **Context commit:** `61c2cbd`

## The gap

Sessions are stateless. `lib/session.ts` issues an HMAC-signed token
`issuedAt.expiresAt.nonce.signature`; `proxy.ts` verifies the signature and the two timestamps and
lets the request through. Nothing is stored server-side, so `POST /api/auth/logout` can only clear
the cookie in the caller's browser.

A token already copied out of the browser therefore stays valid after logout, until its own
expiry — at most 30 minutes of idle time, and never beyond the 12 hour absolute ceiling.

## What is actually at risk

The realistic ways a token leaves the browser, and whether revocation would help:

| Vector | Blocked today by | Would revocation help? |
|---|---|---|
| Read by injected script | `httpOnly` — script cannot read the cookie at all | No |
| Sent cross-site by a hostile page | `SameSite=Strict`, `__Host-` prefix, and the origin check added in `72e2148` | No |
| Read from a subdomain | `__Host-` prefix forbids domain scoping | No |
| Copied off an unlocked/shared machine | nothing | **Yes** |
| Taken by a malicious browser extension | nothing | **Yes** |

CSP does allow `script-src 'unsafe-inline'`, so this app is weaker against XSS than it could be.
That is worth fixing on its own merits, but it does not change this decision: with `httpOnly`, an
injected script cannot read the cookie, and it can already act as the user inside the page whether
or not a revocation list exists. Revocation does not defend against XSS.

So revocation closes a real but narrow gap: **an attacker with physical or extension-level access
to the operator's browser, within 30 minutes of the operator logging out.**

## A global revocation mechanism already exists

This deployment has exactly one account. "Revoke a session" and "revoke every session" are
therefore the same operation, and it is already available: rotate `VISIONAI_SESSION_SECRET` in
Vercel. Every outstanding HMAC fails verification immediately, with no code change and no database
dependency.

Note for the runbook, because it is not obvious: rotating `VISIONAI_PASSWORD_HASH` does **not**
invalidate live sessions. The two secrets are independent. After a suspected password compromise,
both must be rotated.

## Cost of implementing it

The database adapter cannot be used from the middleware. `lib/db/adapter.ts` imports
`better-sqlite3`, `node:fs` and `node:path`; `proxy.ts` gates every non-exempt path, including the
12 MB model assets under `/models/`. Adding a revocation check to the auth path therefore requires:

1. A second, middleware-safe Turso HTTP client, separate from the existing adapter.
2. A `revoked_sessions` table keyed on a `jti` carried in the token, plus expiry-based cleanup.
3. Caching, or the check costs a database round trip on every authenticated request.

And it introduces the consequence that matters most:

> **A database outage becomes an authentication outage.** The project rule is that auth fails
> closed. A revocation check that fails closed means a Turso blip logs the operator out of a live
> CCTV monitoring dashboard and prevents them logging back in. Failing open would make the check
> decorative, and would violate the same rule.

Today a Turso outage degrades alert history and video search while the operator can still watch
cameras. With a mandatory revocation check, it takes down the whole dashboard.

## Decision required

This is an availability trade the operator has to make, not one to make on their behalf:

- **Option A — keep stateless (recommended for now).** Accept a ≤30 minute post-logout window
  against an attacker who already has the operator's machine. Document secret rotation as the
  break-glass revocation. No new failure mode.
- **Option B — implement revocation.** Close that window, and accept that a database outage locks
  the operator out of live camera monitoring.

Recommendation: **Option A**, because the threat it closes requires an attacker who already
controls the operator's browser, while the cost is a new single point of failure in front of a
safety-monitoring system. Revisit immediately if either premise changes — a second account, or a
requirement to revoke one device without disturbing another, flips this.

## Design, for when Option B is chosen

Do not build a per-request lookup. Build a **session epoch**, which matches the single-account
model and is cacheable:

- One row: `session_epoch(id INTEGER PRIMARY KEY CHECK (id = 1), epoch INTEGER NOT NULL)`.
- `createSessionToken()` embeds the current epoch in the signed payload.
- Logout increments the epoch. Every existing token is now invalid — correct semantics here,
  where "log out" means "log out the account".
- Verification compares the token's epoch with the stored one, read through an in-memory cache
  with a short TTL (5–10 s), so the cost is one query per instance per window, not per request.
  The TTL is the bound on how long a revoked token still works, and it must be stated as such.
- Fails closed when the epoch cannot be read, per the project rule — which is exactly the
  availability cost above.

Tests to write with it, per the original brief: valid session; expired session; revoked session;
logout revokes; replaying a pre-logout cookie fails; two sessions both invalidated; database
unavailable fails closed; epoch cache honours its TTL.

## Consequences of choosing A today

- `PROJECT_STATUS.md` continues to list "no server-side session revocation" under *Security
  status* as a known, accepted limitation rather than an unnoticed bug.
- The break-glass procedure is rotating `VISIONAI_SESSION_SECRET`, and rotating the password alone
  is not sufficient.
- Reducing `SESSION_MAX_AGE_SECONDS` narrows the window at the cost of re-authentication
  frequency, and needs no new infrastructure.
