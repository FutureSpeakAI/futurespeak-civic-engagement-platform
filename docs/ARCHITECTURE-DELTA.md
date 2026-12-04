# Architecture delta: independent evidence milestone

Baseline: public v0.1.0, commit `e406e93fac25957d3a639e629265f1fe1508cc8b`,
tree `1c6c3b2cf0b6eda1e3f64153a3e1d2078b49a96f`.
This is a neutral source report. Installation-specific comparisons and decisions
belong in the operator's private records.

| Boundary | Baseline | Development change | Compatibility / remaining gate |
|---|---|---|---|
| Restricted bytes | Native SDK and sidecar signed PUT | Dedicated local/S3 ciphertext transports | Native existing reads/deletion remain optional; no automatic data migration |
| Upload authority | Transferable short-lived native PUT | Session-authenticated application PUT, checked before parsing and again after body receipt | Ordinary intake lock unchanged; source ownership and expiry remain mandatory |
| Sealing | Overwrite-capable native upload | Atomic create-if-absent and verified idempotent seal retry | Database commit failure modeled at the storage boundary; actual DB integration reported separately |
| Cryptography | No application envelope | Random per-object DEK, AES-256-GCM content and key wrapping, authenticated case/source/subject/type/size/expiry/namespace | Service OS identity and separately held wrapping keys are trusted |
| Restricted reads | Sends inside audit transaction | Sends only after successful transaction commit | Assigned-case reviewer authorization is still missing |
| Retention/deletion | DB state plus retryable physical deletion | Persistent object tombstone published before erasure | Configurable approved retention and tamper-evident audit/deletion ledger remain open |
| Backup | Plaintext evidence files | Authenticated encrypted evidence bytes and strict v2 inventory | Entire bundle still contains sensitive unencrypted metadata/DB/media |
| Restore | Recreates snapshot-ready objects | Authenticates files, quarantines all evidence references, closes membership, retains encrypted backup | Active recovery remains unavailable pending current deletion-ledger reconciliation |
| Application data | Ordered SQL migrations through 030 | No schema migration in this milestone | Normal migrations/upgrade/recovery need their own executed acceptance evidence |
| General media | Existing local/S3 adapter | Unchanged | Never share its directory/bucket or serving route with evidence |
| CI and smoke | Unit/manifest checks; loopback checker assumes interface enumeration | Reproducible source/build/unit workflow; literal loopback avoids unnecessary enumeration | CI runs, real endpoints and full runtime gates are separately identified |

## Integration contract

The portable core owns the vault, ciphertext adapter contract, application
authorization entry points and neutral tests. An installation owns its identity,
artwork, eligibility choices, contacts, private records, provider settings and
adopted operational policies. Review source changes and migration compatibility
before applying them downstream. Never copy databases, private configuration,
installation assets, grants or private Git history upstream.

The new source requires no database mutation merely to install the code. Local
or S3 evidence configuration must be deliberate and must not redirect existing
native objects into an empty backend. Existing native data is read/deleted only
through its configured native namespace until a separately reviewed migration
exists. No two-way synchronization or whole-installation replacement is implied.

## Remaining architectural work

Assigned reviewer cases, immutable decision/appeal history, a generic policy
model, owner-approved retention, and an authenticated current deletion ledger are
required before claiming complete membership/evidence support. Storage encryption
does not supply those application properties. See [release status](RELEASE-STATUS.md).
