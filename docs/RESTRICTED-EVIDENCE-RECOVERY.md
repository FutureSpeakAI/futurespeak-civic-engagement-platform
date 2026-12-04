# Portable evidence recovery (experimental, offline only)

This addition authenticates a bounded inventory with HMAC-SHA256, using a
separate 256-bit operator-held ledger key. It copies ready, unexpired
objects between independently keyed namespaces and verifies plaintext
length and SHA-256 before and after every write. The backup itself uses
the restricted encrypted store rather than plaintext export. IDs and
digests in the authenticated ledger remain private; store the ledger in
a protected encrypted backup/control plane. Never publish keys or ledgers.

The restore caller must freeze source writers, obtain the latest trusted
ledger revision from a separately protected checkpoint, and supply both
the authenticated snapshot and current inventory. An authenticated old
snapshot is NOT sufficient. The code refuses omitted references, stale
revisions, resurrection of inactive entries, new/mismatching ready
objects, mismatching digests and namespace reuse. Pending, expired and
deleted entries become destination tombstones, including deletions after
the backup. A successful result explicitly disallows activation.

The caller must preserve the source, backup and destination keyrings and
ledger authentication key through independent protected recovery
procedures. Key loss is fail-closed, not a reason to bypass verification.
The helper does not provision or recover secrets or create a durable DB
ledger; checkpoint creation, independent high-water persistence, key
escrow/rotation, operator authorization, immutable decisions, production
retention, physical deletion of old backups and DB transaction/restore
integration are not implemented here. Freeze all destination writers;
on any failure quarantine the entire partial destination, never open it,
and retry using a new empty namespace. Do not treat a successfully
restored subset as complete. Do not run on a live installation.

The explicit CI-only conformance job downloads a pinned official
SeaweedFS 4.56 Linux binary using its published SHA-256, disables telemetry,
uses a fresh temporary store and random synthetic credentials, and runs
inside a loopback-only network namespace. It exercises real SDK requests,
private access, conditional writes, concurrent deletion, bounded size,
namespace recovery and rejection of enabled versioning. Its outcome is
reported by CI; fixture success does not certify another provider,
distributed storage behavior, TLS, least-privilege operations or physical
purging. No production configuration or real records are read.

The existing application intake lock and native evidence routes remain
unchanged. A03/A04/A05 require application-level and operator acceptance.
