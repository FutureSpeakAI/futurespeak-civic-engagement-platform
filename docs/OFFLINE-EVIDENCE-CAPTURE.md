# Offline evidence capture and database verification

The candidate includes a local operator command for capturing a PostgreSQL
snapshot together with encrypted restricted-evidence objects, and a separate
command for authenticating its database archive. Both commands leave the
installation closed. The complete local installation capture/current-checkpoint/
restore procedure is documented in [Installation recovery](INSTALLATION-RECOVERY.md).
There is no activation command.

The original `capture`/`verify-database` commands documented here are partial
facilities and cannot authorize the new full installation restore. They do not include general
media, private installation configuration, provider credentials, or key custody.
`verify-database` does not read or verify the backed-up evidence objects. It
authenticates the database archive and its receipt against a separately supplied
evidence checkpoint. See [the bound recovery contract](BOUND-EVIDENCE-BACKUP.md)
for the library's additional restore and metadata-reconciliation requirements.

## Build and inspect the command

Use the documented Node.js 24 and pnpm 10.26.1 installation, then build from the
repository root:

```sh
pnpm install --frozen-lockfile
pnpm run build
node artifacts/api-server/dist/evidence-recovery-cli.mjs --help
```

The supported commands take exactly one absolute path to a JSON plan. Passwords
and keys are read from protected files, never command-line arguments. Unknown
fields, unsupported commands and unsafe filesystem permissions are refused.
The tool does not import the running application's configuration, use
`DATABASE_URL`, or enable external delivery. Offline verification does not
initialize a PostgreSQL client.

## Prepare the protected inputs

Run as the Linux service account that owns the evidence and input files. Every
input parent directory and storage root must be canonical, owned by that
account and mode `0700`. Inputs must be ordinary files with a single hard link,
no symlinks, and mode `0600` or `0400`. Evidence keyring files require `0600`.
All ancestor directories and mounts must be trusted against replacement.

Keep source evidence, backup evidence, archive bundles, ordinary media,
installation configuration, input plans, keys and checkpoint authority in
separate directories. Do not place an input file in a storage root or its parent
directory: the command deliberately refuses overlapping directory trees.
Source, backup and bundle paths must not overlap the source repository or any
declared excluded root. The source evidence directory must already exist;
the backup evidence and bundle directories must **not** exist, even if empty.
Their protected parent directories must exist.

Provision independent source and backup keyrings using the
[key-management procedure](RESTRICTED-EVIDENCE-KEYS.md). Never reuse source
wrapping keys for backups. The ledger authentication key, database encryption
key, and every source/backup wrapping key must also differ.

The ledger and database key files use this exact structure:

```json
{
  "format": "fcep-offline-key/v1",
  "purpose": "ledger",
  "keyId": "ledger-2026-01",
  "keyHex": "REPLACE_WITH_AN_INDEPENDENT_RANDOM_32_BYTE_KEY_AS_64_LOWERCASE_HEX_DIGITS"
}
```

The database key file has `"purpose": "database"`. The placeholder above is
intentionally invalid. Generate keys with a cryptographic random generator;
do not put real keys in documentation, source control, command history, receipts
or archive directories. Preserve recovery copies through a separately protected,
tested custody process. This command does not create or certify that process.

## Explicit PostgreSQL connection

Capture supports a local Unix socket or a remote TLS connection verified against
a protected CA file. An explicit protected connection file is required in both
cases. No inherited `PGHOST`, `PGSERVICE`, `PGOPTIONS`, password file or ambient
application connection string selects the database.

Local example:

```json
{
  "format": "fcep-offline-postgresql/v1",
  "transport": "unix",
  "socketDirectory": "/run/postgresql",
  "port": 5432,
  "database": "civic",
  "user": "civic_backup",
  "password": ""
}
```

The Unix socket directory must be canonical and not world-writable. An empty
password is valid only when the database's configured local authentication
allows that service account. The command does not change PostgreSQL access
controls. Use a role with the read permissions necessary for a complete dump.

For TLS, replace `socketDirectory` with `"host": "db.example.org"` and
`"caFile": "/srv/civic/recovery-keys/database-ca.pem"`, and set `transport` to
`"tls"`. The CA input follows the same protected-file requirements. Hostname
verification is required; TLS downgrade and insecure certificate options are
not available. TLS connections are supported in code but require an operator
test against the selected server; the isolated CI fixture uses a Unix socket.

Use an installed `pg_dump` compatible with the server. `pgDumpExecutable` must
name its canonical absolute executable, not a symlink; resolve a distribution
wrapper with `realpath` and select the intended PostgreSQL version explicitly.
The executable must be owned by root or the current service account and must
not be group- or world-writable. The executable and its trusted ancestors are
part of the operator's trusted system.

Obtain the expected database fingerprint through a separately verified
connection to the intended source:

```sql
SELECT md5(current_database() || ':' ||
  coalesce(current_setting('neon.branch_id', true), ''));
```

The fingerprint guards against accidental source selection. It is derived from
the database name and optional Neon branch ID; it is not a globally unique
server identity or an authentication credential. The capture checks the pin
inside the same exported transaction snapshot used by `pg_dump`.

## Capture

Stop the source web process, every worker and any other evidence/database
writer for the entire operation. The required acknowledgement records the
operator's assertion; it is not a process supervisor or proof that all writers
have stopped.

The following example uses synthetic UUIDs. Substitute the source installation's
actual evidence namespace, a fresh backup namespace, real protected input paths,
and the verified source fingerprint. Keep every excluded media/configuration
root in `excludedRoots`; these directories must exist.

```json
{
  "format": "fcep-offline-capture/v1",
  "backend": "local",
  "source": {
    "root": "/srv/civic/evidence-source",
    "namespaceId": "11111111-1111-4111-8111-111111111111",
    "keyringFile": "/srv/civic/recovery-keys/source.json"
  },
  "backup": {
    "root": "/srv/civic/evidence-backups/capture-01",
    "namespaceId": "22222222-2222-4222-8222-222222222222",
    "keyringFile": "/srv/civic/recovery-keys/backup.json"
  },
  "bundleDirectory": "/srv/civic/archives/capture-01",
  "connectionFile": "/srv/civic/recovery-inputs/connection.json",
  "ledgerKeyFile": "/srv/civic/recovery-keys/ledger.json",
  "databaseKeyFile": "/srv/civic/recovery-keys/database.json",
  "pgDumpExecutable": "/usr/lib/postgresql/16/bin/pg_dump",
  "expectedSourceDatabaseFingerprint": "00000000000000000000000000000000",
  "stoppedServicesAcknowledgment": "SOURCE WEB AND WORKERS ARE STOPPED",
  "excludedRoots": ["/srv/civic/media", "/srv/civic/private"],
  "maxDatabaseBytes": 17179869184,
  "maxDumpSeconds": 3600
}
```

```sh
node artifacts/api-server/dist/evidence-recovery-cli.mjs capture /srv/civic/recovery-inputs/capture.json
```

The command reads the ledger and source database identity in a read-only
repeatable-read transaction, streams `pg_dump` using that exact exported
snapshot, and copies eligible objects into the independently keyed backup
store. It publishes `database.enc` and then `receipt.json` in the new bundle
directory with mode `0400`. The receipt is a private inventory, not a public
status artifact. No plaintext database dump is written.

Success prints a small JSON summary containing `result: "encrypted-candidate-created"`,
the database byte count and checkpoint revision. It explicitly reports
`independentCheckpointCustodyEstablished: false`,
`wholeInstallationRecoveryVerified: false`, and `activationAllowed: false`.
This is an encrypted capture candidate, not acceptance of a disaster-recovery
plan or permission to reopen the installation.

The default database bound is 16 GiB and the hard maximum is 1 TiB. Frames are
1 MiB; the bound does not allocate the entire database in memory. The dump
deadline defaults to 3,600 seconds and can be set between 1 and 86,400 seconds.
Connection attempts and SQL statements have separate limits. Object operations
and local filesystem calls still depend on the underlying storage responding.

## Authenticate the database archive offline

Obtain the current signed evidence checkpoint and expected revision from your
separately retained authoritative control state. **Do not copy the checkpoint
out of the bundle you intend to verify.** A valid old checkpoint and its key
can otherwise authenticate an old archive even after newer deletion decisions.
The command can check the supplied signature, revision and exact agreement; it
cannot establish that an external authority supplied the newest record.

```json
{
  "format": "fcep-offline-database-verification/v1",
  "backend": "local",
  "bundleDirectory": "/srv/civic/archives/capture-01",
  "currentCheckpointFile": "/srv/civic/recovery-authority/current.json",
  "currentRevision": 42,
  "expectedSourceNamespace": "11111111-1111-4111-8111-111111111111",
  "expectedBackupNamespace": "22222222-2222-4222-8222-222222222222",
  "ledgerKeyFile": "/srv/civic/recovery-keys/ledger.json",
  "databaseKeyFile": "/srv/civic/recovery-keys/database.json",
  "custodyAcknowledgment": "CHECKPOINT AND REVISION COME FROM INDEPENDENT AUTHORITATIVE STATE",
  "maxDatabaseBytes": 17179869184
}
```

```sh
node artifacts/api-server/dist/evidence-recovery-cli.mjs verify-database /srv/civic/recovery-inputs/verify.json
```

The verifier requires a bundle containing exactly `database.enc` and
`receipt.json`. It authenticates the receipt, every encrypted frame, the final
record, plaintext digest and ciphertext digest, without writing to a database
or object store. Stale/conflicting checkpoint state, wrong keys, changed files,
oversized archives, unsafe permissions and linked inputs fail closed.

Success reports `result: "database-authenticated-against-supplied-checkpoint"`
and `objectBytesVerified: false`. Checking the archive does not verify backup
object availability or authorize restoration. A later evidence deletion or
conflicting checkpoint causes this whole-database verifier to refuse the older
snapshot; it does not silently resurrect deleted records.

## Failure, cancellation and acceptance limits

The command suppresses raw SQL, child-process diagnostics, credentials and input
paths. A failure reports only its phase and sets a nonzero exit status. Inspect
protected local inputs and operator logs in your controlled environment; do not
paste secrets or receipts into public issues.

SIGINT/SIGTERM cancels the work. Database frame processing checks cancellation
between bounded operations. A running `pg_dump` is terminated, then forcibly
stopped if it ignores SIGTERM. A closed stdout stream is not sufficient for
success: the command also requires a successful child exit. A partial result
never grants activation. Preserve partial output privately, investigate it,
and retry using new output paths and a new backup namespace. Never reuse or
overwrite a failed capture's directories.

Focused tests cover protected inputs, wrong pins and keys, conflicting authority,
tampering, cancellation, failure after child stdout, child termination, no-replace
publication, and the verifier's independence from application/DB configuration.
The isolated membership CI job additionally stops its synthetic services before
running the **built** capture and verification commands with a real `pg_dump`,
an actual PostgreSQL ledger and encrypted local objects. Consult that exact
commit's CI result; the fixture does not certify a real operator's environment,
TLS deployment, independent custody, retention policy or full-system recovery.

The separate [full installation recovery procedure](INSTALLATION-RECOVERY.md)
adds protected empty-target restoration, ready local media and supported private
configuration, and a separately supplied full-state checkpoint. A changed
current database/file state conservatively refuses the older snapshot rather
than replaying old personal data. Durable independent checkpoint custody,
key escrow/retirement, backup retention/purge and installation-specific operator
acceptance still require real evidence. Restricted-evidence intake remains
locked outside the explicitly isolated synthetic fixtures.
