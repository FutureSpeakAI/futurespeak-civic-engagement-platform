# Public v1.0 acceptance status

Development milestone checked December 4, 2026. **Not v1.0-ready.**
The previously published release remains v0.1.0 at
`e406e93fac25957d3a639e629265f1fe1508cc8b`.
Verified implementation:
[`ffb55f339f0387c31a3a83b97399156bb8e8d764`](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/commit/ffb55f339f0387c31a3a83b97399156bb8e8d764),
tree `2f6000ea012e9f308013a9a4aa57aac5b2068a15`, in
[pull request #2](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/pull/2).
[CI run 47377514006](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47377514006)
passed source/build checks, isolated real S3-compatible protocol tests and the
isolated PostgreSQL service lifecycle. Its tested merge revision
`bb524d323e541370298e934a2ac31913e241a44e` has the same verified Git tree as the
implemented revision. These are scoped results for that tree. **Every full
acceptance gate below remains open.** Historical installation receipts and
synthetic fixture success do not pass current-candidate product gates.

| Gate | Status | Current evidence and remaining requirement |
|---|---|---|
| A01 fresh independent install | NOT RUN | Frozen installation/typecheck/build and fresh isolated PostgreSQL migrations/service fixture pass; complete independent installation and native first-owner journey still required |
| A02 no mandatory upstream service | BLOCKED | Independent vault and scoped PostgreSQL fixture run without native sessions or external jobs; whole running installation and telemetry-free operation still need current verification |
| A03 local and S3 evidence lifecycle | BLOCKED | Local encrypted service lifecycle and six genuine SDK/HTTP protocol subtests against disposable RustFS pass; complete fresh membership journey and deployment configuration verification remain required |
| A04 crypto, retention and recovery | FAIL | Encrypted objects/key recovery/tombstones tested; current deletion ledger, assigned access, tamper-evident audit and active populated restore missing |
| A05 policy/reviewer/appeal/consent | FAIL | Existing policy is still election-shaped; assigned reviewers, immutable decision history and full appeal path incomplete |
| A06 clean-room role/job workflows | NOT RUN | Real database/service guards pass with seeded Actors, alongside mocked HTTP checks; native authentication/MFA, browser role/job workflows and whole-product E2E remain untested |
| A07 v0.1.0 upgrade and populated restore | NOT RUN | No migration changes; actual named-release upgrade and complete populated recovery remain required |
| A08 exact source/privacy/license/CI | BLOCKED | Source manifest, targeted privacy scan, unchanged licenses and verified remote CI recorded for the implementation tree; full final release archive review and approval remain required |
| A09 Compose runtime, if supported | NOT RUN | Compose remains experimental; no container application-runtime claim |
| B08 public accessibility scope | NOT RUN | No new spoken screen-reader, keyboard, zoom or mobile acceptance run |

## Prioritized technical register

| ID | Priority | Reproduction / evidence | Next required change | Gate |
|---|---|---|---|---|
| E01 | P0 | v0.1.0 adapter imports native SDK and uses sidecar signing; independent adapters now pass real local/PostgreSQL and S3-compatible fixture checks | Complete whole-installation independence and fresh native membership/runtime proof | A02/A03 |
| E02 | P0 | Snapshot alone cannot establish later deletion | Current authenticated deletion ledger plus controlled active recovery; current CLI quarantines | A04/A07 |
| E03 | P0 | Current eligibility routes grant MFA owner/admin broad case access | Assigned-case authorization with revocation/negative tests | A04/A05 |
| E04 | P0 | Decisions live on mutable application rows; audit is ordinary INSERT | Immutable decision/appeal provenance and tamper-evident audited checkpoints | A04/A05 |
| E05 | P0 | Application/schema policy remains two-category primary/runoff shaped | Generic policy constructs and complete synthetic membership workflow | A05 |
| E06 | P0 | Current release lacks populated independent recovery proof | Fresh Linux installation, real v0.1.0 upgrade, media/DB/evidence recovery | A01/A06/A07 |
| E08 | P1 | Provider and spoken assistive-technology checks absent | Separately authorized provider tests and human accessibility assessment | B08 / feature gates |

E07's scoped integration-runner blocker is resolved by the verified remote CI
run: 92/92 API records and 4/4 script tests passed; the S3 job passed six genuine
SDK/HTTP subtests plus its parent (7/7) and cleanup; the PostgreSQL report passed
all 11 evidence groups and verified shutdown. There were no failures or skips.
The environment was Ubuntu 24.04, Node 24.22.3 and pnpm 10.26.1. Local PostgreSQL
and S3 service integration remain **NOT RUN**. Native authentication, full
installation, upgrade and populated recovery remain required under E06 and their
acceptance gates. See [test evidence](TEST-EVIDENCE.md) for exact job links,
fixture boundaries and tested revision identity.

## Release control

Configuring storage never opens intake. Owner bootstrap, membership approval,
community opening, evidence intake, external delivery, payments and source release
are separate actions. No v1.0 tag or installed-site publication is authorized by
this report. See [test evidence](TEST-EVIDENCE.md), [architecture delta](ARCHITECTURE-DELTA.md)
and [evidence security](EVIDENCE-SECURITY.md).
