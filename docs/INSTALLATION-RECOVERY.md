# Offline installation capture and closed restoration

The offline command can capture and restore the supported local installation:
PostgreSQL, encrypted restricted evidence, ready general media, and the supported
private configuration files. It authenticates every archive before writing a
new target, verifies the restored database before changing it, applies security
quarantine, restores files, and leaves the community **closed**. It never starts
web/worker services, enables intake, sends messages, processes payments or opens
the community.

This procedure requires Linux, local evidence/media/configuration storage and
PostgreSQL client binaries compatible with the source. The independent S3
evidence adapter remains available to the application, but this operator command
does not implement S3 installation capture or restoration. Use the exact source
candidate's isolated acceptance results; do not infer production readiness from
unit tests or from a receipt created on another installation.

## What a complete snapshot contains

Three separate protected outputs form one candidate:

| Output | Contents |
|---|---|
| Database bundle | `database.enc`, `receipt.json`, `installation-checkpoint.json` |
| Restricted-evidence backup root | Independently encrypted objects and deletion markers in a distinct namespace |
| Installation-file bundle | `manifest.json` and numbered encrypted media/configuration files |

The file manifest is bound to the exact database receipt. The installation
checkpoint binds that manifest, the database's logical state, the semantic file
inventory and the evidence ledger. Changing an unrelated account, newsletter,
media item or private configuration invalidates an older full snapshot when
compared with an independently supplied current checkpoint. Recovery conservatively
refuses changed state; it does not replay selected old rows over current privacy
decisions.

Supported private files are `installation.json`, `prelaunch.json`, `content.json`,
and `brand` / `brand-footer` images with `.svg`, `.png`, `.webp` or `.jpg`
extensions. Unknown entries in that directory cause refusal. Arbitrary extension
files, environment files, provider credentials, source trees, Git history and
keyrings are not silently included. Do not move an unknown file aside merely to
obtain a success result; extend and verify the recovery contract for that data.

Only ready general media with validated immutable storage keys is copied.
Incomplete uploads are not resumed. Limits are 5 MiB per media file, 8 MiB per
configuration file, 10,000 files and 1 GiB combined file bytes. The default
database/archive and logical-state bounds are each 16 GiB, configurable up to
1 TiB. Logical hashing also limits individual rows to 16 MiB, tables/sequences
to 1,024, and rows to ten million.

The logical database check covers the platform's supported public schema,
rows, constraints, indexes, functions, triggers, policies, column collations,
database locale/version and sequence state/ownership. It excludes owner/OID
identities that necessarily change on a new target. Custom schemas, custom
public collations/types, inheritance/partitioning, rewrite rules, large objects,
unsupported relation kinds and extensions other than `plpgsql` are refused.
Use matching PostgreSQL behavior and locale; an unsupported customization is
not certified by this procedure.

## Prepare protected inputs and independent custody

Stop **all source writers and workers** for capture and current-checkpoint
observation. Keep source and target services stopped throughout restoration.
The acknowledgements below record the operator's assertion; they are not a
process supervisor. The target also refuses other database connections.

Run as the service account. All roots and input directories must be canonical,
service-owned directories with mode `0700`. Plans, keys, connections and
checkpoints must be single-link regular files, mode `0600` or `0400`, without
symlinks. Source media/configuration may retain read bits such as `0644` only
inside its private `0700` root; group/world writes and executable files are
refused. New outputs use protected permissions and no-replace publication.

Keep input plans, keys, independent authority, source data, backup evidence,
database bundles, file bundles and restore destinations in separate directories.
Do not nest these roots or place them in the source repository. The protected
parent directories must exist. New bundle/evidence/restore/receipt directories
must **not** exist, even if empty.

Retain the source, backup and target evidence keyrings separately, using the
[key-management procedure](RESTRICTED-EVIDENCE-KEYS.md). Supply independent
32-byte keys for ledger authentication, database encryption and installation-file
encryption. Key files follow this format, with purpose `ledger`, `database` or
`installation-files` as appropriate:

```json
{
  "format": "fcep-offline-key/v1",
  "purpose": "installation-files",
  "keyId": "files-2026-01",
  "keyHex": "REPLACE_WITH_AN_INDEPENDENT_RANDOM_32_BYTE_KEY_AS_64_LOWERCASE_HEX_DIGITS"
}
```

Retain the **original authentication encryption secret** independently. Restore
requires a protected file with format `fcep-offline-authentication-key/v1` and a
`secret` property containing that original value. Generating a replacement does
not recover encrypted MFA credentials. The command decrypts retained MFA records
to check the supplied secret; an empty MFA inventory cannot prove original-key
custody. Never put these secrets in a plan, command line, repository, receipt or
backup directory.

Use explicit PostgreSQL connection files as described in
[Offline evidence capture](OFFLINE-EVIDENCE-CAPTURE.md#explicit-postgresql-connection).
Unix sockets and verified TLS connections are supported; ambient `DATABASE_URL`
and `PG*` settings do not choose the connection. Source/target database fingerprints
must be obtained independently from their intended connections. The target must
have a different fingerprint, be empty, owned by the supplied database role,
and have no competing clients or custom database objects.

The following examples use fictional namespace UUIDs, placeholder fingerprints
and private paths. Replace them with verified installation values. They are not
ready-to-run credentials or authority evidence.

## 1. Capture a complete candidate

Save this protected plan as `/srv/civic/recovery-plans/capture.json`:

```json
{
  "format": "fcep-offline-installation-capture/v1",
  "backend": "local",
  "source": {
    "root": "/srv/civic/data/evidence",
    "namespaceId": "11111111-1111-4111-8111-111111111111",
    "keyringFile": "/srv/civic/recovery-keys/source.json"
  },
  "backup": {
    "root": "/srv/civic/backup-evidence/candidate-001",
    "namespaceId": "22222222-2222-4222-8222-222222222222",
    "keyringFile": "/srv/civic/recovery-keys/backup.json"
  },
  "bundleDirectory": "/srv/civic/archives/candidate-001-db",
  "connectionFile": "/srv/civic/recovery-plans/source-connection.json",
  "ledgerKeyFile": "/srv/civic/recovery-keys/ledger.json",
  "databaseKeyFile": "/srv/civic/recovery-keys/database.json",
  "pgDumpExecutable": "/usr/lib/postgresql/16/bin/pg_dump",
  "expectedSourceDatabaseFingerprint": "REPLACE_WITH_VERIFIED_SOURCE_FINGERPRINT",
  "stoppedServicesAcknowledgment": "SOURCE WEB AND WORKERS ARE STOPPED",
  "excludedRoots": ["/srv/civic/data/media", "/srv/civic/data/private"],
  "installation": {
    "mediaRoot": "/srv/civic/data/media",
    "privateRoot": "/srv/civic/data/private",
    "bundleDirectory": "/srv/civic/archives/candidate-001-files",
    "filesKeyFile": "/srv/civic/recovery-keys/files.json"
  },
  "maxDatabaseBytes": 17179869184,
  "maxStateBytes": 17179869184,
  "maxDumpSeconds": 3600
}
```

```sh
node artifacts/api-server/dist/evidence-recovery-cli.mjs capture-installation /srv/civic/recovery-plans/capture.json
```

A successful capture reports `installationFilesCaptured: true` and
`wholeInstallationRecoveryVerified: false`. Capture alone is not a restoration
test. Keep all three outputs together under the adopted private backup policy,
while keeping keys and current authority outside those outputs.

## 2. Observe and retain current authority separately

The `installation-checkpoint.json` inside a bundle has purpose `snapshot`.
It is **not** acceptable as the current authority. Obtain a fresh current
observation from the stopped intended source and retain it through independently
controlled storage. This plan writes a new file and never replaces an existing
one:

```json
{
  "format": "fcep-offline-installation-checkpoint/v1",
  "backend": "local",
  "sourceNamespace": "11111111-1111-4111-8111-111111111111",
  "connectionFile": "/srv/civic/recovery-plans/source-connection.json",
  "expectedSourceDatabaseFingerprint": "REPLACE_WITH_VERIFIED_SOURCE_FINGERPRINT",
  "ledgerKeyFile": "/srv/civic/recovery-keys/ledger.json",
  "mediaRoot": "/srv/civic/data/media",
  "privateRoot": "/srv/civic/data/private",
  "outputFile": "/srv/civic/recovery-authority/current-001.json",
  "stoppedServicesAcknowledgment": "SOURCE WEB AND WORKERS ARE STOPPED",
  "custodyAcknowledgment": "CHECKPOINT IS RETAINED IN INDEPENDENT AUTHORITATIVE STORAGE",
  "maxStateBytes": 17179869184
}
```

```sh
node artifacts/api-server/dist/evidence-recovery-cli.mjs checkpoint-installation /srv/civic/recovery-plans/current.json
```

Save the example plan at the command's `current.json` path first. Refresh and
retain authority according to actual source changes and the recovery policy.
A directory named `recovery-authority`, a signature, or the acknowledgement
string cannot prove that the newest observation survived independently.
`independentCheckpointCustodyEstablished` therefore remains `false` in command
results. If only an old bundled snapshot survives, do not manufacture a current
checkpoint from it or claim deletion-safe recovery. Establishing off-host
custody, durable retention, key retirement and physical backup purging requires
separate operational acceptance.

## 3. Restore into new isolated targets

Ordinary `restore` requires the full installation bundle and current checkpoint;
the earlier evidence-only `capture`/`verify-database` formats cannot authorize a
whole-database restore. Keep all external delivery/payment settings disabled and
provider credentials absent. Prepare a new empty target database and protected
parents for the new evidence/media/private/receipt directories.

```json
{
  "format": "fcep-offline-restore/v1",
  "backend": "local",
  "bundleDirectory": "/srv/civic/archives/candidate-001-db",
  "currentCheckpointFile": "/srv/civic/recovery-authority/current-001.json",
  "currentRevision": 1,
  "expectedSourceNamespace": "11111111-1111-4111-8111-111111111111",
  "expectedBackupNamespace": "22222222-2222-4222-8222-222222222222",
  "ledgerKeyFile": "/srv/civic/recovery-keys/ledger.json",
  "databaseKeyFile": "/srv/civic/recovery-keys/database.json",
  "custodyAcknowledgment": "CHECKPOINT AND REVISION COME FROM INDEPENDENT AUTHORITATIVE STATE",
  "backup": {
    "root": "/srv/civic/backup-evidence/candidate-001",
    "namespaceId": "22222222-2222-4222-8222-222222222222",
    "keyringFile": "/srv/civic/recovery-keys/backup.json"
  },
  "target": {
    "root": "/srv/civic/recovered-evidence/attempt-001",
    "namespaceId": "33333333-3333-4333-8333-333333333333",
    "keyringFile": "/srv/civic/recovery-keys/target.json"
  },
  "targetConnectionFile": "/srv/civic/recovery-plans/target-connection.json",
  "expectedTargetDatabaseFingerprint": "REPLACE_WITH_VERIFIED_EMPTY_TARGET_FINGERPRINT",
  "authenticationKeyFile": "/srv/civic/recovery-keys/authentication.json",
  "pgRestoreExecutable": "/usr/lib/postgresql/16/bin/pg_restore",
  "receiptDirectory": "/srv/civic/recovery-receipts/attempt-001",
  "appUrl": "https://community.example.org",
  "stoppedServicesAcknowledgment": "SOURCE AND TARGET WEB AND WORKERS ARE STOPPED",
  "installation": {
    "bundleDirectory": "/srv/civic/archives/candidate-001-files",
    "filesKeyFile": "/srv/civic/recovery-keys/files.json",
    "mediaRoot": "/srv/civic/recovered-media/attempt-001",
    "privateRoot": "/srv/civic/recovered-private/attempt-001"
  },
  "maxDatabaseBytes": 17179869184,
  "maxStateBytes": 17179869184,
  "maxRestoreSeconds": 3600
}
```

Set `currentRevision` to the actual evidence revision in the independently
retained current checkpoint, not the illustrative `1`. Save the plan as
`/srv/civic/recovery-plans/restore.json`, then run:

```sh
node artifacts/api-server/dist/evidence-recovery-cli.mjs restore /srv/civic/recovery-plans/restore.json
```

The command authenticates the complete database, evidence and file inventories
before establishing the target. It installs a durable `fcep_recovery_guard`
hold before restoring the database. The normal migrator, web and worker startup
checks refuse a held target. It then verifies the restored logical database,
rebinds evidence to the new namespace, preserves tombstones, invalidates pending
uploads, revokes authentication artifacts, suspends contact consent, quarantines
pending delivery, and restores/read-checks the media/configuration bytes.

The new `checkpoint.json` and `recovery.json` receipts are published **before**
the hold is released. A receipt describes verified output that was still held
at publication; its existence does not prove release. Successful command exit
and the result `installation-restored-closed` with
`runtimeHoldReleaseConfirmed: true` confirm completion of that final operation.
`wholeInstallationRecoveryVerified: true` describes this verified supported
restoration, while `activationAllowed: false` remains explicit. It does not
certify independent custody or authorize a public launch.

## Failure, review and opening

On any failure, keep the target isolated, retain its hold and all partial output,
and investigate the named phase without posting private inputs. Do not drop the
guard to silence an error, reuse partial destinations or select an older
checkpoint to make a stale archive pass. Correct the cause and retry into new
empty targets. The CLI never uses `pg_restore --clean` or overwrites a running
installation.

After success, configure the new local media/private/evidence roots and original
authentication secret explicitly. Review recovered content visibility, roles,
MFA, private files and operational settings. The restored target has a new
evidence namespace and produces a new checkpoint; source authority cannot be
reused as its current authority. Establish its backup and independently retained
checkpoint process before resuming normal operation.

Run any upgrade separately under the documented upgrade procedure. Generate new
recovery codes after a fresh MFA sign-in. Review provider outcomes and suspended
consent before resuming any outbound work. A subsequent opening is the owner's
separate action after the normal readiness gates pass; recovery supplies no
activation command.
