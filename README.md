# FutureSpeak Civic Engagement Platform

Self-hosted publication, discussion and civic-organizing software powered by the
FutureSpeak.AI application. Each operator runs an independent installation,
database and storage. No central participant registry, license server, paid
identity subscription or FutureSpeak-hosted service is required for the core.

**Original code: AGPL-3.0-only.** Commercial operation is permitted subject to the
license. Preserve third-party notices. This is software you may keep and operate;
it is not a promise of perpetual hosting, updates, security support or continued
availability of optional providers. See [licensing and attribution](docs/LICENSE-AND-ATTRIBUTION.md).

## Start here

**Development candidate, not v1.0.** Start with the current
[release status](docs/RELEASE-STATUS.md) and [test evidence](docs/TEST-EVIDENCE.md).
The Linux/Node/PostgreSQL path has prior v0.1.0 verification as described below;
that does not establish runtime acceptance of this development candidate.
See [v0.1.0 release verification scope](docs/RELEASE-VERIFICATION.md) for the shipped
read-only checker, separately executed integration scope and explicit exclusions.
Historical private-candidate results are not fresh execution of this package.
The included Docker/Compose recipe is **experimental and unverified for this
release**. A preceding candidate's build reached image export before exceeding
its build environment's storage quota. That was not a runtime test of this
revised recipe; do not promote earlier container results to this release.

1. Read the [support and storage limits](docs/STORAGE.md), especially membership evidence.
2. Follow [quickstart](docs/QUICKSTART.md) and [installation](docs/INSTALLATION.md).
3. Set protected [configuration](docs/CONFIGURATION.md); never commit your `.env`.
4. Run explicit migrations; start web and a separately supervised durable worker.
5. Register your own account, enroll an authenticator and use the one-time owner setup.
6. Configure your own organization, contacts and policies. First registration is
   only a member; it does not confer ownership or open the community.

Fresh installations have **no default accounts**, inactive ownership, a closed
community, no enabled external delivery/payments, and locked eligibility intake.
Optional generic demonstration seeding is explicit, not automatic.

## Important membership-evidence limitation

This development branch implements a **separate encrypted local/S3 evidence
backend**, with immutable sealing, authenticated context, protected recovery keys
and persistent deletion tombstones. It is not a completed membership release.
Native Replit compatibility retains existing reads/deletion only.
**Ordinary evidence intake is deliberately locked on all
installations, including configured native-storage installations.** Only isolated
synthetic fixtures can exercise that workflow. There is no production intake
unlock switch in this release. Do not solicit personal evidence. Operator restore
quarantines evidence until a current deletion ledger can be reconciled; it does
not reactivate documents from an old backup. See the
[evidence threat model and remaining gates](docs/EVIDENCE-SECURITY.md).

The eligibility schema is optional and owner-versioned: locality, group label,
qualifying years and evidence requirements are configuration, not an installed
organization's election policy. Its participation fields currently model
primary/runoff evidence; they are not a universal eligibility-rule engine.
See [storage](docs/STORAGE.md) and [administration](docs/ADMIN-GUIDE.md).

## Documentation

| Topic | Guide |
|---|---|
| System, deployment, entities and lifecycle diagrams | [Architecture](docs/ARCHITECTURE.md) |
| First install and prerequisites | [Quickstart](docs/QUICKSTART.md), [Installation](docs/INSTALLATION.md) |
| Environment and safe defaults | [Configuration](docs/CONFIGURATION.md) |
| Workers, monitoring, backup, upgrade and recovery | [Operations](docs/OPERATIONS.md) |
| Privacy, retention, deletion and TLS | [Security/privacy](docs/SECURITY-PRIVACY.md), [SECURITY](SECURITY.md) |
| General media and separate encrypted restricted evidence | [Storage](docs/STORAGE.md), [Evidence security](docs/EVIDENCE-SECURITY.md) |
| Data transfer and corresponding source | [Portability](docs/PORTABILITY.md) |
| Reader/member/contributor journeys | [User guide](docs/USER-GUIDE.md) |
| Staff, owner and launch/reclose controls | [Admin guide](docs/ADMIN-GUIDE.md) |
| Optional providers and honest unavailable states | [Integrations](docs/INTEGRATIONS.md) |
| Building, isolated checks and contributing | [Development](docs/DEVELOPMENT.md), [CONTRIBUTING](CONTRIBUTING.md) |
| Current development gates and executed checks | [Release status](docs/RELEASE-STATUS.md), [Test evidence](docs/TEST-EVIDENCE.md) |
| Release process and historical changes | [Release checklist](docs/RELEASE-CHECKLIST.md), [Changelog](CHANGELOG.md) |

Architecture diagrams use Mermaid, rendered by GitHub. They describe implemented
relationships and safety gates, not proof of provider approval or legal compliance.

## Attribution

- Stephen C. Webster — Project Manager
- ChatGPT (OpenAI GPT-6) — AI Senior Developer (AI-assisted contribution)
- Replit Agent — implementation contributor

The model designation in the requested credit is project-lead supplied attribution,
not independently verified runtime/model provenance. See [attribution](docs/LICENSE-AND-ATTRIBUTION.md).

## Release status

Read the candidate's verification report, not historical claims from another
installation. Local fixtures do not establish OAuth approval, live email/social/
payment exchange, accessibility certification, production ingress security or
legally effective policies. Container runtime, external providers and restricted
evidence support must be reported separately. No publication of an installed site
follows from distributing this source.
