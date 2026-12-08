# Release status

## Distribution level

**Developer preview; public v1.0 acceptance is incomplete.** This repository is
an independent AGPL-3.0-only source distribution. It contains no operator
accounts, adopted membership policy, private installation data or provider
credentials. Installing or upgrading it does not open a community.

The reference environment is Linux, Node.js 24, pnpm 10.26.1 and PostgreSQL 16+.
Native Linux and Compose are tested separately. Use the results attached to the
exact commit you download: [GitHub Actions](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions).
The workflow name describes its scope; its existence alone is not a pass.

## Capability boundaries

| Capability | Current scope |
|---|---|
| Publication, editorial review, discussion and organizing | Implemented; representative distinct-role scenarios are covered by isolated HTTP/PostgreSQL tests |
| Local identity and staff authorization | Native accounts and TOTP MFA; explicit owner setup; current roles and session proof checked by the server |
| Owner readiness and schedule | Explicit audited records of performed checks; all six current-source gates retained; owner-controlled earliest date and separate opening/reclosing |
| Independent operation | PostgreSQL and persistent local/S3 media; no mandatory upstream account or hosted license check |
| Membership policy | Operator-versioned events, residency requirements, instructions, effective dates and review intervals; no installed policy |
| Ordinary membership without documents | Available only under an explicit active policy requiring no participation or residency evidence; verified identity, assigned MFA review, separate approval and opening remain required |
| Restricted-evidence adapters | Encrypted local and S3 objects, scoped review, durable ledger and deletion markers; HTTP lifecycle tested with synthetic records |
| Real restricted-evidence intake | **Locked.** Neither local/S3 configuration nor native storage credentials enable it |
| Ordinary database/media backup and restore | Operator command; new empty target; restored installation closed, sessions revoked and external work quarantined; portable evidence history causes an explicit hold |
| Restricted installation recovery | Offline local capture, current whole-installation checkpoint and restore commands cover database, evidence, supported local media and private configuration; an interrupted restore keeps runtime blocked; independent checkpoint custody and installation acceptance remain release gates |
| Optional email, social, OAuth and payments | Adapters are present; disabled or unavailable until configured; live exchanges require separate operator verification |
| Accessibility | Automated browser/axe and keyboard checks cover selected journeys; spoken assistive-technology acceptance remains open |

## Acceptance gates

| Gate | Required evidence | Disposition |
|---|---|---|
| Independent installation | Frozen install, build, explicit migrations, closed defaults and runtime on native Linux | Enforced by Independent runtime and upgrade; check exact commit |
| Container installation | Non-root image, startup, worker, persistence and populated database restore | Enforced by Isolated Compose runtime; check exact commit |
| Source distribution | Deterministic manifest/archive, credential-pattern screen, installed dependency inventory and usable advisory report | Enforced by Safe source verification and Distribution verification; check exact commit |
| Evidence adapters | Local/S3 encryption, lifecycle, negative access and recovery scenarios | Enforced by Isolated storage conformance and Portable membership lifecycle; synthetic scope only |
| Member and staff journeys | Actual authenticated APIs with distinct identities, permissions, editorial, moderation and organizing scenarios | Enforced by Portable membership lifecycle; representative rather than exhaustive |
| Ordinary document-free admission | Production-mode application/review/approval and a member contribution, with source endpoints locked and policy invalidation enforced | Enforced by Independent runtime and upgrade; identity delivery itself is installation-specific |
| Owner opening workflow | Explicit evidence records, current ownership/MFA, freshness/source matching, stale-version refusal, earliest-date gate and actual open/reclose | Enforced by Independent runtime and upgrade; operator assertions do not substitute for real-world acceptance |
| Complete restricted recovery | All supported database, media, evidence and private configuration state; independently retained current checkpoints; deletion reconciliation; retained keys and backups | Local operator commands and isolated automated acceptance are provided; **independent durable custody, retention/purge and installation acceptance remain open**; complete S3 orchestration is not provided |
| Real evidence acceptance | Operational/security/privacy review, operator policy and complete restricted recovery | **Open; intake locked** |
| Manual accessibility | Spoken screen-reader review and installation-specific mobile/zoom/keyboard acceptance | **Open** |
| Live integrations and ingress | Actual provider authorization/delivery, DNS/TLS/proxy/cookies and adopted operator policies | **Installation-specific; not established by this source release** |

Passing an automated gate never authorizes a live installation, real evidence
collection, external messages, payment processing or an operator's legal policy.
The complete v1.0 claim requires the open applicable gates above to be closed.

## Evidence and reporting

[Test evidence](TEST-EVIDENCE.md) records the command scopes and known checkpoints.
[Verification scope](RELEASE-VERIFICATION.md) explains the isolation model and
exclusions. [Operations](OPERATIONS.md) describes supported operator procedures.
If a test fails, retain the failure and identify the affected commit. Do not
substitute a passing older run or count overlapping suites as independent proofs.
