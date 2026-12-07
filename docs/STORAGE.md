# Storage support and limitations

| Purpose | Supported implementation | Important limitation |
|---|---|---|
| Core relational state | Independent PostgreSQL | Persist and back up it; source code contains no live database |
| General media/files | Persistent local filesystem or S3-compatible adapter | Enforce application authorization; bucket access is not content permission |
| Private installation configuration | Protected runtime directory; optional native provisioning integration | Never include another installation's configuration/artwork |
| Restricted eligibility evidence | Native compatibility and independently tested encrypted local/S3 adapters | Portable HTTP intake is synthetic-only; ordinary intake locked; optional deletion-only maintenance |
| Recovery bundles | Protected persistent backup destination | Sensitive private operational data, never public release assets |

## General media

Local directories must be owned by the service account and mounted persistently.
Web and worker must use the same backend. S3 configuration is explicit and
provider-dependent: verify private access, endpoint/TLS, signing, permissions,
lifecycle and deletion on your chosen service. Do not infer a working provider
from installed SDKs or configured variable names.

Uploads pass size/type/purpose checks; images are decoded and validated. Published,
private, confidential and historical references have distinct serving rules.
Changing bytes after an approved snapshot must not silently change what is
published. A URL capable of downloading private material is sensitive.

## Restricted evidence

Portable local and S3 adapters now implement authenticated per-object
envelope encryption, immutable sealing and tombstones. Their HTTP intake
integration is verified only in disposable synthetic fixtures. Ordinary
intake remains disabled. Independent operators can provision a separate
maintenance-only deletion capability without enabling reads or uploads.
General media is never a fallback. See [key management](RESTRICTED-EVIDENCE-KEYS.md),
[durable ledger](RESTRICTED-EVIDENCE-LEDGER.md) and
[fixture integration](PORTABLE-MEMBERSHIP-FIXTURE.md).

The native backend's isolated tests can create sealed, integrity-checked objects,
expire/delete them and restore ready unexpired sources into a different private
namespace. Ordinary intake has no runtime enable switch. Do not tell applicants
to upload personal records on an independent or native installation.

The adapters and synthetic workflow implement purpose authorization, bounded
uploads, encryption, immutable sealing, deletion markers and cross-namespace
recovery components. Active ordinary intake still requires complete operator
recovery, independent current-checkpoint custody, deletion reconciliation across
the installation, key/backup retention and operational acceptance. See
[release status](RELEASE-STATUS.md) for the remaining gates.

## Backup and restoration

A database dump does not contain file bytes. The ordinary operator utility
includes checksummed media and, when using configured native evidence storage,
ready unexpired evidence bytes. Pending/deleted/expired evidence is not restored
as live evidence. An incomplete older bundle containing live evidence references
without bytes is refused complete-restore certification. Ordinary backup refuses
portable evidence history rather than silently omitting it.

For local restricted storage, the separate
[offline capture and database verifier](OFFLINE-EVIDENCE-CAPTURE.md) binds an
encrypted PostgreSQL snapshot to a separately encrypted object backup. This is
not a complete installation restore command and does not replace independently
retained authoritative checkpoint state.

Use a separate empty database and media/private namespace for restoration.
Same-namespace restore must not overwrite source evidence. Restore verifies
relationships and hashes and leaves intake locked. Preserve authentication
encryption material through a separate protected recovery process; never publish it.

Encryption at rest for PostgreSQL, general local media, S3, backups and disks is
an operator/hosting responsibility unless a specific adapter explicitly supplies
it. Do not claim end-to-end encryption or legal compliance merely from TLS.
