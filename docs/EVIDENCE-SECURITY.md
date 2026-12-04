# Restricted evidence security and recovery

## Scope and current release boundary

The independent evidence implementation provides encrypted local-filesystem and
S3-compatible object storage behind a common contract. It is a foundation for
restricted membership evidence; ordinary intake remains locked, and completed
storage tests do not approve live collection or establish complete membership
and disaster-recovery readiness.

Implementation references:

- [Object contract and context](../artifacts/api-server/src/platform/restricted-evidence/contracts.ts)
- [Envelope vault](../artifacts/api-server/src/platform/restricted-evidence/vault.ts)
- [Protected keyring loader](../artifacts/api-server/src/platform/restricted-evidence/keyring.ts)
- [Local object transport](../artifacts/api-server/src/platform/restricted-evidence/local-store.ts)
- [S3 object transport](../artifacts/api-server/src/platform/restricted-evidence/s3-store.ts)
- [Application facade](../artifacts/api-server/src/platform/eligibility-storage.ts)
- [Recovery validation](../artifacts/api-server/src/platform/restricted-evidence/recovery.ts) and [operator utility](../artifacts/api-server/src/operations-cli.ts)

## Trust boundaries and threat model

| Boundary | Protection provided | Limitation |
|---|---|---|
| Applicant to API | Session/account checks, ownership, declared purpose, current policy/expiry, bounded bytes and repeated checks under row locks | These HTTP/database paths still need complete isolated role and lifecycle integration tests |
| API to evidence store | Dedicated namespace; ciphertext only; fixed object identity grammar; no public object URL | The service account processes plaintext and can access recovery keys |
| Ciphertext to case | Authenticated binding to namespace, object purpose, source, application, subject, content type, declared size and expiry | Context binding is not a reviewer assignment or a complete tenant authorization system |
| Object mutation | Authenticated encryption, embedded plaintext digest, immutable conditional publication, post-write verification | A storage administrator can deny service, delete objects or replay old objects; no trusted historical anti-rollback ledger is established |
| Host filesystem | Service ownership, private permissions, canonical paths, symlink/nonregular-file refusal and atomic publication | A compromised service account, root administrator or host is outside this protection boundary |
| Recovery bundle | Ciphertext authentication and inventory/reference checks; no included evidence keys; deny active evidence restoration | Database/media/configuration and manifest metadata still contain sensitive information; whole-bundle encryption is an operator responsibility |

The design protects evidence contents when a storage volume, object store or
evidence-payload backup is exposed without the separately protected keyring. It
does not provide end-to-end encryption against the application operator, protect
plaintext already viewed by an authorized person, or guarantee deletion from
provider replicas/backups. Object identities, sizes, envelope key IDs and context
hashes remain visible in the evidence store. The application database and backup
manifest contain additional case metadata.

Do not call this a security audit, legal-compliance determination, malware
scanner, hardware-backed key service or cryptographically tamper-evident audit
log. Keep host access, database permissions, TLS, private buckets, supervision,
incident response and dependency maintenance within the operator's controls.

## Envelope encryption and integrity

Every incoming/sealed envelope uses a new random 256-bit data-encryption key
(DEK). AES-256-GCM encrypts an embedded SHA-256 digest plus the sanitized image.
A configured 256-bit key-encryption key wraps the DEK using a separate
AES-256-GCM operation. Both operations use independently generated 96-bit
nonces and 128-bit authentication tags.

The authenticated header carries format version, membership-evidence purpose,
storage namespace fingerprint, exact object key, a hash of the reconstructed
case context and the wrapping-key ID. Separate `content:` and `wrap:` prefixes
bind the two cryptographic uses. Decryption verifies the header, key availability,
GCM authentication and embedded digest. Corruption, mismatched context, changed
namespace, missing/revoked key or unsupported format denies access.

Incoming and sealed objects have different authenticated identities; copied
incoming bytes cannot simply be renamed into a valid sealed object. SHA-256
checksums in a backup manifest detect accidental corruption but are not signatures
and do not replace envelope authentication or current deletion history.

The application decodes and re-encodes supported single images before encryption.
This removes image metadata and unrelated trailing bytes; it does not establish
that a document is truthful, sufficiently redacted or legally appropriate to
collect. The reviewer still needs an approved, minimal-evidence policy.

## Key custody, rotation and loss

Configure the version-1 JSON keyring documented in [storage](STORAGE.md#protected-keyring).
It must be a service-owned, nonsymlinked file with no group/other permissions;
mode `0600` is the operating convention. Keep it outside source, media, evidence
and backup directories. Protect parent directories and recover the file through
a separate operator-controlled custody process.

For rotation, generate a new random key privately, add it under a new key ID,
and make that ID active through an atomic protected-file replacement. Retain the
old, nonrevoked keys needed to read existing objects and permitted backups. Verify
new-object writes and old-object reads using synthetic data before considering
rotation verified. The implementation reloads the keyring for cryptographic
operations; changing the active ID does not automatically rewrite existing
envelopes, and there is no supported bulk in-place rewrapping procedure yet.

To revoke a key, select another valid active key and include the revoked ID in
`revokedKeyIds`. Future operations requiring that ID fail closed even if its key
bytes remain present. Revocation is not physical erasure and cannot retract
plaintext already disclosed. It also makes dependent backups unreadable through
this application; record that consequence before using revocation as an incident
response measure. Do not silently remove revocation when restoring an old keyring.

Loss of all nonrevoked copies of a required key means its evidence cannot be
recovered from ciphertext. Authentication-secret recovery does not recover this
separate keyring. Store a separately encrypted recovery copy, control access and
test a complete synthetic recovery exercise. No usable key is supplied in source,
examples, fixtures or application export bundles.

## Authorization, sealing and deletion

The storage contract does not accept a user-supplied case context as authority.
The HTTP application reconstructs context from locked source/application records,
checks the current actor, and applies purpose and expiry rules. Privileged reads
use the existing role/current-session MFA checks and commit the audit event before
returning plaintext. Reviewers are **not yet restricted to assigned cases**; that
granularity remains an explicit blocker. There is no public or transferable signed
upload/download URL on the independent path.

Local writes fsync a temporary ciphertext file, publish it by an atomic hard link,
and sync the containing directory. S3 writes require `If-None-Match: *`; providers
that do not honor conditional creation are not qualified. Duplicate identical
operations can be retried, but conflicting bytes are rejected. Incomplete uploads
cannot be sealed as complete evidence.

Deleting a sealed source first publishes a durable source tombstone, then removes
sealed and incoming bytes. Subsequent vault access denies a tombstoned source.
Expiry is checked even if physical cleanup is delayed. Local bounded enumeration
can remove stale temporary ciphertext files older than its conservative cleanup
window; this is not a general orphan-reconciliation or backup-deletion service.

Tombstones are not yet an authenticated current deletion ledger, and the backup
workflow does not reconcile them against subsequent withdrawals. Storage-admin
rollback and old backups remain a threat. S3 deletion affects the current object;
version histories, replication, retention locks and backup copies require explicit
provider/operator treatment. The application's existing fixture retention window
is not an adopted legal retention policy. Do not promise timely physical erasure
from every copy when outages or provider policies prevent it.

## Recovery stays quarantined

Format-v2 backups carry authenticated encrypted evidence and checksummed context
metadata without keys. Before database restoration, the CLI checks declared bytes,
envelope authentication and recovered keys. It then verifies the evidence inventory
against the database snapshot. A different evidence namespace is required, even
for metadata-only evidence snapshots that could later trigger cleanup.

There is no current authenticated deletion-ledger reconciliation. Therefore the
CLI marks restored evidence references deleted/unavailable, clears their serving
object references and retains ciphertext only in the protected backup. That is a
quarantine decision, not a claim that every backup copy has been erased. It records
`needs_review`, `activeEvidenceRestored: 0` and
`deletionLedgerReconciled: false` when evidence requires recovery review.

The low-level vault can authenticate a synthetic export and re-encrypt it into a
different isolated namespace without overwriting objects. That primitive is not
exposed as permission to reactivate historical evidence. Full operational recovery
remains **A04 NOT PASSED**. A failed or partial restore must stay isolated with
workers stopped; correct the cause and retry in a fresh empty target.

Legacy native read/delete compatibility preserves access to existing installation
objects. It does not add encryption to them retrospectively. Native plaintext
evidence backup/restore is refused pending a separately reviewed migration; no
silent storage replacement or private-data copying is performed.

## Remaining acceptance work

| Requirement | Current limit |
|---|---|
| Full independent membership lifecycle | Local/vault and injected S3 tests do not prove HTTP registration, contact verification, submission, review and admission against PostgreSQL |
| Reviewer scope and immutable decisions | Assigned-case access, immutable decision history, appeals/corrections and renewal need completion and negative role tests |
| Tamper-evident operational history | Existing audit events are not a cryptographically authenticated event/deletion history |
| Retention and minimum collection | Requires operator adoption and appropriate legal/privacy review; no live intake approval exists |
| Current deletion history during recovery | Missing reconciliation prevents active restoration of evidence from an old bundle |
| Real S3 implementation | Conditional creation, checksum/stream behavior, outage handling, permissions, versioning/deletion and cross-namespace recovery need testing on the selected service |
| PostgreSQL and deployment recovery | New populated database restore, upgrade and complete application lifecycle were not executed here; Compose runtime remains unverified |
| Live operation | No production intake switch or automatic activation is supplied; technical storage configuration alone does not pass the release gate |

Use exact revision-bound test evidence for results. Distinguish local filesystem
execution, injected S3 contract/failure tests, pure manifest/reference validation,
real service integration and operator acceptance. Do not combine these scopes
into a claim that the full evidence acceptance gate has passed.
