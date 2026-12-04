# Storage support and limitations

Restricted evidence now has independent local-filesystem and S3-compatible
implementations. **Ordinary evidence intake remains locked.** Configuring a
backend does not grant permission to collect personal records or establish that
the full membership/recovery acceptance gates have passed.

| Purpose | Implementation | Current qualification |
|---|---|---|
| Core relational state | Independent PostgreSQL | Persist and back it up; evidence encryption does not encrypt database metadata |
| General media/files | Persistent local filesystem or S3-compatible adapter | Existing general-media authorization and lifecycle; separate from restricted evidence |
| Private installation configuration | Protected runtime directory; optional native provisioning integration | Contains private operator configuration and assets; never publish it |
| Restricted evidence | Dedicated encrypted local filesystem or S3-compatible object transport | Local synthetic filesystem/vault tests and injected S3 contract tests; full application lifecycle and real S3 service verification remain separate gates |
| Legacy restricted evidence | Explicit native compatibility selection | Existing read/delete path only; no native upload or plaintext backup/restore fallback |
| Recovery bundles | Protected persistent backup destination | Evidence objects are encrypted in format v2; the complete database/media/configuration bundle is still sensitive and is not encrypted as a whole by this utility |

See [evidence security](EVIDENCE-SECURITY.md) for the trust model, key recovery,
deletion limits and unresolved release gates. Implemented code is not an approval
to open intake.

## General media

Local directories must be owned by the service account and mounted persistently.
Web and worker must use the same backend. General media uses `MEDIA_DIR` or the
existing `S3_*` configuration. Private bucket access alone does not authorize a
person to read an application record.

Uploads pass size/type/purpose checks; images are decoded and validated. Published,
private, confidential and historical references have distinct serving rules.
Changing bytes after an approved snapshot must not silently change publication.
The evidence backend never falls back to these media directories or buckets.

## Restricted evidence configuration

The [storage facade](../artifacts/api-server/src/platform/eligibility-storage.ts)
selects exactly one backend. New installations should retain
`EVIDENCE_STORAGE_BACKEND=disabled`. A missing selector also means disabled unless
an existing `PRIVATE_OBJECT_DIR` explicitly selects native compatibility.
Invalid settings and storage/key failures deny access; they do not switch to
another backend.

| Variable | Requirement |
|---|---|
| `EVIDENCE_STORAGE_BACKEND` | `disabled`, `local`, `s3`, or `replit` compatibility; no intake-enable value |
| `EVIDENCE_KEYRING_FILE` | Required for local/S3; canonical absolute path to a protected JSON keyring, described below |
| `EVIDENCE_LOCAL_DIR` | Required for local; dedicated canonical absolute persistent directory outside source, media and backups |
| `EVIDENCE_S3_BUCKET` | Required for S3; dedicated private bucket different from general-media `S3_BUCKET` |
| `EVIDENCE_S3_PREFIX` | Required for S3; installation-specific segments of letters, digits, `_` or `-`, separated by `/`, without a leading or trailing slash |
| `EVIDENCE_S3_ENDPOINT` | Required for S3; explicit HTTPS origin, without credentials, query, fragment or path |
| `EVIDENCE_S3_REGION` | Required for S3; explicit provider region |
| `EVIDENCE_S3_FORCE_PATH_STYLE` | `true` only when required by the chosen provider; otherwise `false` |
| `EVIDENCE_S3_ACCESS_KEY_ID`, `EVIDENCE_S3_SECRET_ACCESS_KEY` | Required for S3; explicit restricted-storage credentials, separate from general media |
| `PRIVATE_OBJECT_DIR` | Existing native installation configuration only; retain privately when selecting `replit` |

For the Linux local adapter, the evidence root and its child directories must be
service-owned mode `0700`; object files must be service-owned mode `0600`.
Symlinked paths, unsafe ancestors, nonregular files and out-of-bounds object
identities are rejected. Writes publish completed ciphertext atomically and
never overwrite an existing object. These protections assume the service account
and host administrator are trusted. Do not mount the directory in a web root.

S3 needs private bucket policy and credentials scoped to the installation prefix
for get, conditional put, delete and complete listing. The provider must honor
atomic `If-None-Match: *` writes. There is no overwrite fallback and no signed
upload/download URL. Authentication failures, provider outages, incomplete reads,
unexpected response shapes and operation timeouts fail closed. Verify those
semantics on the selected service before claiming it supported in deployment;
an injected SDK transport is not a real-provider test.

## Protected keyring

Place the keyring outside source, general media, evidence storage and backup
directories. Use a canonical absolute path, service ownership and mode `0600`;
do not use a symlink. Protect its containing directory and recovery copies.
The file is bounded to 32 KiB. It is reloaded for cryptographic operations so
future operations observe key changes rather than relying on a long-lived cache.

The following is a **nonfunctional schema example**. Its placeholder must be
replaced privately with the canonical Base64 encoding of 32 cryptographically
random bytes. Do not use the authentication secret, a password, or a sample key.

```json
{
  "version": 1,
  "activeKeyId": "evidence-current",
  "keys": {
    "evidence-current": "REPLACE_WITH_BASE64_OF_32_RANDOM_BYTES"
  },
  "revokedKeyIds": []
}
```

Keep the keyring out of Git, shell output, application logs and application backup
bundles. Store separately protected recovery copies under the operator's adopted
custody procedure. Test recovery with synthetic objects before relying on it.
Changing the active key affects new envelopes; it does not rewrap old objects.
Retain nonrevoked old keys until all objects and permitted backup copies depending
on them have been accounted for. See the rotation/revocation procedure in
[evidence security](EVIDENCE-SECURITY.md#key-custody-rotation-and-loss).

## Evidence upload and access behavior

The independent path accepts a single PNG, JPEG or WebP image, at most 3 MiB and
16 million decoded pixels. The application derives case/user/expiry context from
locked database rows. The image decoder validates the declared format and
re-encodes the image to remove metadata and unrelated trailing data before
encryption. Objects use generated identities, not applicant-supplied paths or
filenames. The response uses a fixed download filename.

Incoming and sealed bytes are encrypted separately. Immutable sealing supports
safe identical retries and rejects conflicting content. Reads authenticate the
envelope, case context and namespace and deny expired or tombstoned evidence.
The HTTP route checks the current actor and application and commits its read
audit before sending plaintext. The storage primitive itself does not authorize
users: callers must enforce application permissions.

The ordinary intake guard has **no production enable switch**. Only the existing
strictly isolated synthetic fixture path can exercise application intake.
Full assigned-reviewer permissions, immutable decision/appeal history and an
authenticated audit/deletion history are still release requirements. Do not
present the current adapter as a completed live membership-review system.

## Backup and restoration

The operator utility emits `futurespeak-private-backup-2` bundles. Ready,
unexpired evidence is exported as authenticated encrypted envelopes, with context,
namespace, byte lengths and SHA-256 checksums. Keys are deliberately excluded.
Database, media and runtime configuration remain separate sensitive contents of
the bundle; protect and encrypt the entire bundle through the operator's backup
system. A database dump alone does not contain object bytes.

Restore validates inventory, checksums, envelope authentication, required keys and
database reference consistency. It requires an empty isolated target and a
different evidence namespace. The current CLI **does not restore evidence as
active**: it denies restored evidence references and retains available encrypted
objects only in the protected backup. The outcome records evidence recovery as
`quarantined`/`needs_review`, with zero active evidence objects restored. Community
opening, membership approvals, contact permissions and queued external work also
remain restricted by the restore procedure.

There is no current authenticated deletion-ledger reconciliation. An old backup
cannot establish that a later withdrawal or deletion did not occur. Consequently,
quarantine is partial recovery, **not a pass for A04** or a complete evidence
restore. The isolated low-level cross-namespace restore primitive does not change
that operational verdict. Native backups containing plaintext evidence are
refused; they require a separately reviewed migration. Legacy format-v1 bundles
are accepted only when they contain no evidence payload inventory.

No new populated PostgreSQL restoration, complete HTTP membership workflow or
Compose runtime has been executed in this work environment. Local filesystem
tests, injected S3 contract/failure tests and pure recovery-validation tests have
different scopes. Use the versioned test evidence for exact results, and retain
NOT RUN for unexecuted deployment and provider checks.
