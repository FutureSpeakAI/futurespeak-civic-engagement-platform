# Restricted evidence foundation (development only)

This branch replaces the experimental first local-store draft with a single
atomic state file per opaque evidence reference. The release's existing
eligibility-storage and intake guards are deliberately unchanged.

## Contract and threat model

The trusted application supplies a namespace UUID, a tenant/case/evidence
reference, prevalidated bounded bytes, and an explicit keyring. These are
not bearer credentials. This primitive is NOT an HTTP authorization layer.
Do not route ordinary uploads or reads to it before current-session MFA,
case assignments, membership authorization, content validation, database
transitions, retention and auditing are integrated and independently tested.

Local Linux filesystem requirements: persistent service-owned mode-0700
root and trusted ancestors; no general media directory, no public web root,
no shared write access, and a filesystem that provides atomic link/rename
and file/directory fsync semantics. The service validates directory and
file ownership/modes and refuses symlinks. A hostile service account, root,
malicious mounted filesystem or full-system rollback is outside this model.

The v2 record uses a fresh 256-bit data encryption key for each object.
AES-256-GCM protects both the data and the wrapping of its DEK by a
separately provisioned key-encryption key. Independent random 96-bit nonces
and authenticated context bind both operations to the format, namespace,
tenant, case, evidence ID, key ID and purpose. No plaintext content or
digest is stored in the envelope; the returned plaintext digest is
sensitive metadata. The ciphertext length and opaque IDs are not hidden.

Keys are supplied out of band, with one active key and explicitly retained
historical keys. Rotation affects new writes; old keys decrypt old records.
There is no automatic rewrap, remote KMS, key export, recovery ceremony,
memory-zeroization guarantee or key-revocation workflow yet. Losing the
only wrapping key makes data unreadable. Never commit keys to source.

Writes stage an encrypted file, fsync, and publish with a no-replace hard
link. Deletion atomically replaces the same state file with a permanent
tombstone. Concurrent seal/delete cannot recreate a deleted state. Reads
check the state inode again after authenticated decryption. Already-returned
plaintext cannot be recalled. Uncertain fsync/cleanup failures need
reconciliation, not blind replay. A process crash can leave encrypted
.pending files; orphan cleanup, power-loss testing, backup retention and
physical purge are not implemented. Do not delete tombstones or restore
stale state over newer deletion decisions.

Raw ciphertext cannot be transplanted across namespaces. A future
authorized offline restore must verify source metadata and hashes, honor
deletion/expiry ledgers, decrypt and re-seal into the new namespace with
separate keys. No production backup/restore procedure is established.

## Verified component tests

2026-12-04: Linux container, Node 22.16.0, TypeScript 5.8.3, installed Node
type definitions. Only the two source files below were compiled with strict
checking, target ES2022 and CommonJS output into an isolated temporary
directory. No database, external network, real applicant data or provider
credentials were used. Node's native test runner executed 10 tests as root
and repeated all 10 as an unprivileged Linux user (nobody); both runs had
10 passes, 0 failures, 0 skipped. This is not the full supported Node 24
workspace build or integration suite.

Initial milestone tested Git blob identities at commit 8c7db0f6125f60b5b9f214001545c9206b2c0fd6 (before the shared codec refactor):
- artifacts/api-server/src/platform/restricted-evidence-local.ts:
  a3af10c1bfc39f1b780e708bdab27638101274ca
- artifacts/api-server/tests/restricted-evidence-local.test.ts:
  4b20de79188371d9d410bb8fe1b4c43b232fda6a

Tests cover envelope authentication, key changes and missing keys,
concurrent immutability/deletion, ciphertext substitution and tampering,
size boundaries, file modes, symlink rejection and invalid identifiers.
The existing intake lock remains closed. A03/A04 are NOT passed:
application authorization, retention, cross-namespace recovery, and
provider/crash behavior still require work. See the later
[experimental S3 adapter](RESTRICTED-EVIDENCE-S3.md) for its separate scope.
Full release acceptance remains required before merge/release.
