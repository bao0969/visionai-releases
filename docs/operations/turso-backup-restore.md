# Turso backup and restore runbook

Status: procedure prepared; no production export or restore drill was run during the 2026-09-21 audit because no Turso operator credential or isolated restore database was provided.

## Policy target (not yet an achieved SLA)

- Provisional RPO: at most 24 hours through one encrypted export per day. Turso PITR may reduce this, but its retention depends on the subscribed plan and must be checked in the Turso console before relying on it.
- Provisional RTO: two hours from incident declaration to an operator-verified replacement database and Vercel cutover.
- Retention proposal: 7 daily, 4 weekly and 12 monthly encrypted snapshots. Confirm storage cost, privacy requirements and deletion policy before enabling automation.
- Restore drill: quarterly and after any schema/storage migration. Backup creation alone is not evidence of recoverability.

Turso documents that `db export` creates a SQLite snapshot but it may lag the latest changes. It also documents PITR as a new database rather than an in-place rollback. See [db export](https://docs.turso.tech/cli/db/export), [db create/import flags](https://docs.turso.tech/cli/db/create), and [point-in-time recovery](https://docs.turso.tech/features/point-in-time-recovery).

## Daily backup

1. Use an operator workstation or locked CI runner with Turso CLI authentication. Never place its token in the repository, command history, build log or artifact metadata.
2. Record the production database name, UTC start/end time and application commit. Do not record the database URL or token.
3. Export without overwriting an existing file:

   ```text
   turso db export <production-db> --output-file <timestamped-snapshot.db>
   ```

4. Verify the local file before treating the job as successful:

   ```text
   pnpm run backup:verify -- <timestamped-snapshot.db> --require alerts,video_events,login_attempts
   ```

   The verifier runs SQLite integrity and foreign-key checks, records SHA-256, and reports only table names/counts—never row contents.
5. Encrypt the snapshot with the organization's approved KMS/backup system before it leaves the runner. Restrict decrypt access to recovery operators and keep audit logs. A checksum is integrity evidence, not encryption.
6. Upload the encrypted object to storage with versioning/immutability, apply the retention policy, then remove the unencrypted working copy using the runner's approved secure-cleanup procedure.
7. Store the UTC timestamps, object identifier, byte size, SHA-256, verification result and responsible operator. Never store tokens alongside this record.

## Isolated restore drill

1. Choose a new name such as `visionai-restore-drill-YYYYMMDD`. Never point the command at the production database and never delete production data.
2. Decrypt one retained snapshot into a restricted temporary directory and re-run `backup:verify`.
3. Create a new database from the file and wait until ready:

   ```text
   turso db create <restore-drill-db> --from-file <snapshot.db> --wait
   ```

4. Create a short-lived database token outside the repository. Configure a local/staging VisionAI instance with the restored URL/token; do not change Vercel production variables.
5. Run `/api/health`, the isolated HTTP smoke, and authenticated read-only checks. Compare every expected table's count with the verifier output. Exercise one disposable write/read/delete record in the drill database only.
6. Record measured restore time, snapshot age, integrity result, schema/table counts, app commit and any migration needed. The drill passes only if the application can read and write the isolated database and the counts match.
7. Revoke the drill token. Destroy the drill database only after the report is retained and a second operator confirms the exact database name.

## Incident cutover

Prefer PITR when the required timestamp is inside the plan's verified retention window:

```text
turso db create <replacement-db> --from-db <production-db> --timestamp <RFC3339-UTC> --wait
```

Otherwise restore the most recent verified export with `--from-file`. Validate the replacement exactly as in the drill, create a new application token, update both `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` together in Vercel, redeploy, then verify `/api/health` and an authenticated read/write flow. Keep the old database read-only/unreferenced until the incident owner approves deletion; Turso restore is not in-place and rollback means switching the two environment variables back.

## Current blockers

- Production backup schedule, encrypted storage and retention ownership are not configured in this repository.
- Actual Turso plan/PITR window is not verified.
- No isolated restore drill has been executed, so RPO/RTO above remain targets rather than measured guarantees.
