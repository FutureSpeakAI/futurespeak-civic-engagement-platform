# Public v1.0 acceptance status

Development milestone checked December 4, 2026. **Not v1.0-ready.**
The previously published release remains v0.1.0 at
`e406e93fac25957d3a639e629265f1fe1508cc8b`.
Current evidence applies only to the source revision containing this report;
historical installation receipts do not pass current-candidate gates.

| Gate | Status | Current evidence and remaining requirement |
|---|---|---|
| A01 fresh independent install | NOT RUN | Frozen installation/typecheck/build pass; complete running Node/PostgreSQL installation and first-owner journey still required |
| A02 no mandatory upstream service | BLOCKED | Independent local vault uses no native API; whole running installation and telemetry-free operation still need current verification |
| A03 local and S3 evidence lifecycle | BLOCKED | Local storage/vault and injected S3 contract tests pass; genuine compatible endpoint and complete fresh membership journey required |
| A04 crypto, retention and recovery | FAIL | Encrypted objects/key recovery/tombstones tested; current deletion ledger, assigned access, tamper-evident audit and active populated restore missing |
| A05 policy/reviewer/appeal/consent | FAIL | Existing policy is still election-shaped; assigned reviewers, immutable decision history and full appeal path incomplete |
| A06 clean-room role/job workflows | NOT RUN | Mocked evidence HTTP checks do not establish native authentication, database authorization or whole-product E2E |
| A07 v0.1.0 upgrade and populated restore | NOT RUN | No migration changes; actual named-release upgrade and complete populated recovery remain required |
| A08 exact source/privacy/license/CI | BLOCKED | Source manifest, targeted privacy scan, unchanged licenses and local tests recorded; remote CI and final release archive approval tracked separately |
| A09 Compose runtime, if supported | NOT RUN | Compose remains experimental; no container application-runtime claim |
| B08 public accessibility scope | NOT RUN | No new spoken screen-reader, keyboard, zoom or mobile acceptance run |

## Prioritized technical register

| ID | Priority | Reproduction / evidence | Next required change | Gate |
|---|---|---|---|---|
| E01 | P0 | v0.1.0 adapter imports native SDK and uses sidecar signing | Implemented independent encrypted adapters; complete live-endpoint/runtime proof | A02/A03 |
| E02 | P0 | Snapshot alone cannot establish later deletion | Current authenticated deletion ledger plus controlled active recovery; current CLI quarantines | A04/A07 |
| E03 | P0 | Current eligibility routes grant MFA owner/admin broad case access | Assigned-case authorization with revocation/negative tests | A04/A05 |
| E04 | P0 | Decisions live on mutable application rows; audit is ordinary INSERT | Immutable decision/appeal provenance and tamper-evident audited checkpoints | A04/A05 |
| E05 | P0 | Application/schema policy remains two-category primary/runoff shaped | Generic policy constructs and complete synthetic membership workflow | A05 |
| E06 | P0 | Current release lacks populated independent recovery proof | Fresh Linux installation, real v0.1.0 upgrade, media/DB/evidence recovery | A01/A06/A07 |
| E07 | P1 | Local runner denies Unix sockets; has no PostgreSQL/container binaries | Execute reviewed isolated integration on a capable fresh runner; never use an installed DB | A01/A03/A07 |
| E08 | P1 | Provider and spoken assistive-technology checks absent | Separately authorized provider tests and human accessibility assessment | B08 / feature gates |

## Release control

Configuring storage never opens intake. Owner bootstrap, membership approval,
community opening, evidence intake, external delivery, payments and source release
are separate actions. No v1.0 tag or installed-site publication is authorized by
this report. See [test evidence](TEST-EVIDENCE.md), [architecture delta](ARCHITECTURE-DELTA.md)
and [evidence security](EVIDENCE-SECURITY.md).
