# Bound database and restricted-object recovery

These offline components bind an exported PostgreSQL transaction snapshot to an
authenticated evidence inventory and an independently encrypted object backup.
They prepare **quarantined recovery output**. They do not enable evidence intake,
start application services, or authorize a recovered installation to go live.

## Streaming database backup

`restricted-evidence-stream-backup.ts` supplies the v2 file APIs:

- `captureBoundBackupFile` accepts the dedicated snapshot client, source and
  backup stores, independent ledger/database keys, a `pg_dump` byte iterable,
  and an absolute encrypted output path. It returns the authenticated receipt
  and path only after the file is durably written and published without replacing
  an existing file.
- `verifyBoundBackupFile` checks the complete encrypted file and current
  authoritative checkpoint without writing any destination objects or database.
- `restoreBoundBackupFile` repeats that full preflight, restores objects under a
  distinct destination tenant/namespace, and delivers authenticated database
  chunks to the caller's restore process. It always returns
  `activationAllowed: false`. Metadata reconciliation and release acceptance are
  separate requirements.

The v2 receipt also authenticates a source database fingerprint read inside the
snapshot transaction. It is derived from the database name and, when present,
the Neon branch identity. The archive encryption key is bound to that identity.
The restore caller must supply a freshly checked target database fingerprint;
the helper rejects the source identity before writing any destination data.
This deliberately requires a different database name or branch, even if two
independent PostgreSQL servers happen to use the same name. The fingerprint is
a guard against choosing the source by mistake, not a credential or proof that
the target is empty. The caller must still verify a new empty target and stopped
services before invoking the restore helper.

The database is processed in 1 MiB frames. The default database size limit is
16 GiB; an operator can supply a smaller or larger explicit limit up to the
1 TiB hard bound. This is an input limit, not a requirement to allocate that
much memory. The library buffers individual frames plus the producer's current
input chunk and downstream backpressure. No plaintext dump file is created.
The producer should supply bounded chunks, as a normal `pg_dump` stdout stream
does, and the consumer must avoid accumulating those chunks into a whole dump.

Each backup generates a new 256-bit salt and derives a per-archive encryption
key from the database key using HKDF-SHA-256. AES-256-GCM frames use monotonically
indexed nonces under that derived key. Associated data binds the format, source
namespace, ledger revision and authentication code, backup namespace, frame
position and frame length. A final authenticated record binds the total
plaintext count and SHA-256 digest. The independently authenticated receipt
also binds the full ciphertext count/digest, chunk count and snapshot ledger.
Reordered, duplicated, truncated, appended or substituted frames fail validation.

Recovery authenticates **every frame and the terminal record before any
destination writes**, discarding each preflight plaintext chunk immediately.
It then reads the same open file descriptor and authenticates each frame again
before returning that frame's plaintext to the restore consumer. This second
pass prevents a changed ciphertext frame from delivering unauthenticated bytes
after preflight. File identity, size and timestamps are checked around recovery;
a changed file or interrupted restore leaves the destination quarantined.
Authenticated data delivered before a later failure may already have reached
the destination, so a failure is never permission to use that partial database.

## Operator and caller contract

Stop application writers and workers for the entire capture/recovery operation.
Use a dedicated transaction-capable PostgreSQL client. The dump callback must
use **exactly** the exported snapshot identifier it receives and must reject
when `pg_dump` fails, including a nonzero exit after stdout closes. A successful
end of stdout alone is insufficient. The restore callback must consume its
entire iterable and await successful `pg_restore` completion; early return or a
failed child process must fail recovery.

The encrypted file's parent must be a canonical, service-owned Linux directory
with mode `0700`. All ancestors must be trusted against replacement. Capture
uses an exclusive temporary file, fsync and atomic no-replace publication; the
completed file has mode `0400`. Verification accepts owned regular files with
mode `0400` or `0600`, a single hard link, and no symlinks. It does not trust
files in shared directories. A hostile service UID, root user, or underlying
filesystem is outside this local isolation boundary.

Use independent 256-bit database and ledger authentication keys, and dedicated
independently keyed object stores. Source, backup and recovery namespaces must
all differ. Never put keys in the backup directory, source repository, general
media store or receipt. Preserve the receipt atomically in protected storage;
an encrypted file with no successfully retained receipt is an incomplete backup.
A failed capture can leave a partial encrypted object namespace. Quarantine it
and use a new empty namespace for a retry.

The `current` checkpoint and its expected revision must come from independently
retained authoritative state, **not from the backup being restored**. Whole
database recovery deliberately refuses any newer or conflicting evidence
checkpoint instead of resurrecting deleted records. A valid HMAC proves
integrity under its key; it does not independently prove that an operator
supplied the newest checkpoint. Object-only recovery retains its separate
latest-ledger deletion reconciliation behavior.

## Compatibility and verification scope

The original `restricted-evidence-bound-backup.ts` v1 Buffer API remains for
compatibility with small fixtures; its 64 MiB limit is unchanged. V1 and v2 have
distinct formats and receipts. There is no silent format conversion or
in-place overwrite of old archives.

The streaming test suite captures and restores a generated dump larger than
64 MiB without constructing the complete plaintext dump in memory. It exercises
real local encrypted object stores and the actual frame encryption and file
handling. Negative cases include damaged late authentication tags, wrong keys,
changed receipts, reordered/truncated/appended frames, stale checkpoints,
namespace mismatches, byte limits, producer failure, consumer failure, incomplete
consumption, symlinks, hard links, shared permissions and a ciphertext write
racing the second pass. A changed source fingerprint and a target matching the
source are rejected. These unit tests use a synthetic snapshot client; they
do not by themselves certify a real PostgreSQL installation or production backup
process.

The [offline capture and database-verification commands](OFFLINE-EVIDENCE-CAPTURE.md)
remain available for component-level archive checks. The separate
[complete local installation procedure](INSTALLATION-RECOVERY.md) binds ready
local media and supported private configuration to the database receipt, requires
a current whole-installation checkpoint, and orchestrates a new target restore.
It rejects snapshots after any observed unrelated account or consent change,
validates the restored logical state, rebinds evidence metadata and preserves
tombstones. A durable recovery hold blocks runtime until quarantine, files and
receipts are complete. The restored community remains closed.

Independent durable checkpoint custody, key escrow/retirement, backup
retention/purge and operational policy acceptance remain release gates. Complete
offline S3 orchestration is not supplied. Do not remove the ordinary
backup/restore hold or enable real intake based only on these component tests.
