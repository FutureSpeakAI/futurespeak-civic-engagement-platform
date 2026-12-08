# Service operations, recovery and upgrades

## Daily operations and monitoring

Supervise web and worker separately. Inspect `/api/healthz`, service availability,
worker/job status, disk/object-store capacity, backup freshness and bounded error
logs. An HTTP response is not proof that scheduled work or provider delivery works.
Forward logs to an operator-controlled protected destination with adopted retention.
Never log authorization headers, cookies, evidence, recipient lists or database URIs.

Use the actual service names you installed. On systemd this typically means
`systemctl status <web-unit> <worker-unit>` and `journalctl -u <unit>`. On Compose:

```sh
docker compose ps
docker compose logs --tail=100 web worker migrate
```

Logs can contain operational/private data; do not post them publicly without review.

Jobs are durable PostgreSQL rows. The worker claims due jobs transactionally,
checks approved/current state and records results. Pending work surviving a restart
is not permission to resend an uncertain provider attempt. `needs_review` is a
deliberate stop for ambiguous outcomes. Fix authentication or configuration before
explicitly retrying `authorization_required` or `needs_setup` work.

## Backup/export

Install PostgreSQL client binaries. Configure protected persistent `BACKUP_DIR`.
Run under the trusted operator account and intended database/storage environment:

```sh
node artifacts/api-server/dist/operations-cli.mjs backup
node artifacts/api-server/dist/operations-cli.mjs export
```

The resulting bundles contain private database/authentication/member/contact
records, media and runtime configuration. They are **not public source releases**.
Restrict access, encrypt off-host copies and adopt retention/deletion obligations.
Preserve authentication encryption material separately; the bundle excludes
environment secrets. Losing keys can make retained encrypted material unusable.

General media is checksummed through the configured backend. Configured native
evidence backup includes ready, unexpired sealed sources separately, with their
hashes/relationships. A database-only dump is not a complete file/evidence backup.
Portable evidence uses a separate recovery path; ordinary backup refuses a
nonempty portable evidence ledger. See the restricted recovery hold below.

The built health status distinguishes backup freshness from successful restoration.
A verified backup becomes stale after 24 hours; this warns about freshness rather
than deleting its historical verification. Plan off-host scheduling yourself.

## Restore into a new isolated target

1. Stop all target web/worker processes. Use a separate **empty database**, empty
   media and private-config directories, and a different object namespace.
2. Recover the required encryption secret privately. Set the target's own origin.
   Disable external delivery and payments and leave provider credentials absent.
3. Set `RESTORE_CONFIRMATION` to `RESTORE INTO EMPTY DATABASE` in the protected
   operator environment and run:

```sh
node artifacts/api-server/dist/operations-cli.mjs restore /protected/bundle
pnpm --filter @workspace/api-server migrate
```

4. Any phase/checksum/count failure is a failed restoration. Preserve evidence;
   correct the cause and use another empty target. Do not expose a partial target.
5. Start only matching web first. Verify content/media relationships, visibility,
   histories, roles and review decisions before starting a worker.
6. Sign in afresh and verify MFA. Restore revokes sessions/session proofs,
   verification tokens and recovery codes while preserving account roles and
   authenticator enrollment. Generate new recovery codes securely.
7. Review contact permission: restored newsletter/notification/participation
   consent is suspended. Retained withdrawal tokens protect opt-outs. Pending
   external work is quarantined as `needs_review`, not blindly replayed.

For configured native evidence, restoration requires a distinct private namespace
and checks written bytes by reading them back. Pending/deleted/expired sources
must not be resurrected. An older live-source database without source bytes is
not certified as a complete evidence restore. Intake remains locked.

Raw `pg_dump --format=custom` / `pg_restore --no-owner --no-privileges` are lower-level
tools. They do not apply the application utility's session/consent revocation,
delivery quarantine, media validation or origin handling. Do not start an enabled
worker over an unreviewed raw snapshot.

## Migration, upgrade and rollback

1. Read release notes, security changes and compatibility limits.
2. Restore a protected copy into an isolated environment; disable external effects.
3. Build the new release with its frozen lockfile and test the upgrade there.
4. Back up the actual installation through its approved operational process.
5. Stop **every** old web and worker process; run the explicit migration command:

```sh
pnpm --filter @workspace/api-server migrate
```

6. Start the matching new web, verify it, then start the matching worker.

Web startup does not silently perform migrations. Current ordered SQL migrations
are intended to be safely repeatable, but an individual release still needs actual
execution evidence. This release does not ship destructive migration-interruption
verification. See RELEASE-VERIFICATION.md for current scope. A synthetic prior
schema is not an old binary; normal restart is not interrupted-transaction proof.

Mixed-version authentication upgrades are unsupported. A factor-proof migration
may require users to verify MFA again. Code rollback alone cannot undo schema/data
changes or restore the old security boundary. Restore a verified pre-upgrade
database/media/runtime snapshot **together with** matching old binaries.

## Troubleshooting

| Symptom | Check |
|---|---|
| Cannot connect | Correct privately resolved database URI, intended host/TLS, least-privilege role |
| Missing tables | Explicit migrator completed against the intended target; never use `drizzle push` |
| Login/origin rejected | Actual `APP_URL`, HTTPS/proxy forwarding and secure cookies |
| MFA fails | Correct clock and factor, current session proof; never bypass MFA |
| Missing file | Matching persistent backend, purpose/ownership/current references and object availability |
| Worker idle | Separate service, correct database/release, due jobs and enabled module |
| Email absent | Disabled effects, consent/suppression, transport setup, queued status; SMTP is not inbox proof |
| Source download 503 | Package corresponding source or configure an actual source repository |
| Evidence upload 503 | Deliberate ordinary intake lock or unsupported backend, not permission to bypass it |
| Restore refuses | Empty isolated target, complete manifest/bytes, correct keys and separate namespace |

Record exact release identities and observations without publishing private values.

## Restricted recovery hold

Ordinary backup refuses a nonempty portable evidence ledger, even if its
entries are only deletion markers. Ordinary restore rejects portable evidence
history or an unexpired native evidence bundle without a separately protected
current deletion checkpoint. Do not treat a valid old checksum as permission
to restore removed information. Preserve existing protected backups; arrange
reviewed restricted-object recovery rather than removing this guard. The
restored community is always closed, regardless of the snapshot's launch state.
Only the operator may authorize a subsequent opening after all gates pass.

The [complete local installation recovery procedure](INSTALLATION-RECOVERY.md)
provides offline capture, a fresh whole-installation checkpoint and restoration
into new targets. It requires explicit protected inputs, independent keys, pinned
databases, stopped services and separately retained current authority. It covers
the supported database, local evidence, ready local media and allowlisted private
configuration. Any observed change to unrelated account, consent or other state
refuses an older snapshot. A durable database hold blocks web and worker startup
until all restoration, reconciliation and quarantine steps succeed. Recovery
keeps the community closed and does not establish independent checkpoint custody,
provider acceptance or permission to collect evidence. Ordinary backup's portable
evidence hold remains in place; use the explicit offline procedure.

The narrower [database archive verifier](OFFLINE-EVIDENCE-CAPTURE.md) remains
available for component-level evidence backups; those bundles cannot be used by
the complete installation restore command.
