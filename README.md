# FutureSpeak Civic Engagement Platform

**Build your community. Own your infrastructure. Keep your independence.**

Open-source, self-hosted software for independent civic journalism, community
discussion and organizing. Created through a human–AI collaboration at
[FutureSpeak.AI](https://futurespeak.ai/).

[FutureSpeak.AI](https://futurespeak.ai/) ·
[Blue Hive: real-world implementation](https://bluehive.network/) ·
[Quickstart](docs/QUICKSTART.md) ·
[Download & verify](docs/DOWNLOAD-AND-VERIFY.md) ·
[Release status](docs/RELEASE-STATUS.md)

[![Safe source verification](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/workflows/safe-source.yml/badge.svg?branch=main)](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions)
[![AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](LICENSE)

> **Release status: developer preview.** Native Linux and Docker Compose,
> independent storage, upgrades, recovery and representative membership
> workflows have been tested with isolated synthetic fixtures. This is not an
> unconditional production v1.0 certification. Read the
> [current release status](docs/RELEASE-STATUS.md) before inviting participants.
> Real restricted-evidence intake is locked.

## Why this exists

Communities deserve the ability to publish information, deliberate, organize
and hold institutions accountable without renting their entire civic life from a
social media company.

FutureSpeak Civic Engagement Platform brings publishing, civic reference,
discussion and organizing into one independently operated application. A local
publication, neighborhood organization, nonprofit, advocacy organization or
other civic group can use the software to establish its own digital home, with
its own editorial standards, identity, data and operating policies.

There is no mandatory FutureSpeak account, central participant registry, hosted
identity subscription or license server. Each installation has its own
PostgreSQL database and storage. The open-source license lets operators inspect,
modify and run the application on infrastructure they control, subject to its
terms. Infrastructure and optional third-party services can still incur costs.

The software is not tied to any particular political party or locality. The
distributed application starts with a neutral **Community** identity. It does
not include Blue Hive's articles, artwork, membership records, adopted policies,
accounts, database or credentials.

## What you can build

| Area | Capabilities |
|---|---|
| Independent publishing | Articles, editorial review, version history, scheduled work and public information |
| Community discussion | Moderated discussions, reporting, restrictions and appeals |
| Civic reference | Source-linked records, directories, meeting preparation and participation resources |
| Organizing | Initiatives, events, tasks and community workflows |
| Membership and identity | Local accounts, authenticator MFA, distinct staff roles and configurable human-reviewed membership policies |
| Administration | Site identity, policies, scoped staff permissions, operational controls and separate opening decisions |
| Infrastructure | Persistent local or S3-compatible general media, durable jobs, corresponding-source export and documented recovery |

These are implemented capabilities with different release and operational
boundaries. Some integrations require separately configured credentials and
verification. Restricted-evidence adapters and their synthetic tests do **not**
authorize real-world collection of private records.

## Blue Hive: the project in practice

[Blue Hive](https://bluehive.network/) is FutureSpeak.AI's independent local
civic publication and a real-world implementation of this software in Bee Cave,
Texas. It demonstrates how civic journalism and accessible public information
can be brought together with independently controlled community infrastructure.

The reusable platform and Blue Hive are separate projects. The public repository
contains the software, not Blue Hive's private installation or political
identity. Blue Hive's public editorial experience does not imply that its
community membership, evidence intake, delivery or payment features are open.

Visit [FutureSpeak.AI](https://futurespeak.ai/) to learn about the company and
its wider work in applied AI, software engineering and independent technology.

## Architecture at a glance

```mermaid
flowchart TD
    R["Readers, contributors and staff"] --> W["Web application and API"]
    W --> DB["Independent PostgreSQL database"]
    W --> M["Persistent media storage"]
    J["Separately supervised durable worker"] --> DB
    J --> M
    J -. "Optional; separately enabled" .-> P["External service providers"]
```

The core is designed for Linux and Docker Compose, not a specific hosting
vendor. The web process and durable worker use the same release and protected
configuration. Use a dedicated database, persistent storage and HTTPS for public
operation. General media and restricted evidence have different storage and
recovery requirements. See the [architecture](docs/ARCHITECTURE.md) and
[hosting matrix](docs/HOSTING-MATRIX.md) for the supported deployment contract.

## Quickstart: a new local evaluation

**Reference environment:** Linux, Node.js 24, pnpm 10.26.1, PostgreSQL 16+;
the Compose path requires Docker with Compose and Node.js 24 on the setup host.

Choose a verified revision using [Download & verify](docs/DOWNLOAD-AND-VERIFY.md),
then run the following in a fresh checkout, with no existing environment file:

```sh
git clone https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform.git
cd futurespeak-civic-engagement-platform
# Pin the verified revision you selected before generating credentials.
node scripts/source-manifest.mjs . --check
node scripts/verify-public-delta.mjs .
node scripts/init-installation.mjs
docker compose config --quiet
docker compose up --build -d
```

Open [http://localhost:3000](http://localhost:3000). The initializer creates
independent random database, authentication and one-time owner secrets in a
protected local environment file. It refuses to overwrite an existing
environment. Never commit or share that file.

1. Register your own account and enroll an authenticator.
2. Complete the one-time owner setup according to the
   [Quickstart](docs/QUICKSTART.md).
3. Configure your organization, contacts, branding and policies.
4. Review the [owner readiness](docs/OWNER-READINESS.md),
   [security](docs/SECURITY-PRIVACY.md) and
   [operations](docs/OPERATIONS.md) guides before considering community opening.

Fresh installations have **no default accounts**, inactive ownership, a closed
community, no enabled external delivery or payments, and locked evidence intake.
First registration only creates a member; it does not grant ownership.
Optional fictional demonstration data is explicit, not automatic.

For native Linux, public HTTPS hosting, upgrades, managed infrastructure,
separate workers or recovery, follow the complete documentation rather than
treating the local example as a production deployment recipe.

## Membership with or without documents

An operator can explicitly configure a currently effective policy that requires
**no participation or residency evidence**. Ordinary members can then consent,
apply and receive an assigned human review without uploading documents. Verified
email, current-session MFA for the reviewer, separate administrator approval and
the owner's community-opening decision still apply. Policy changes invalidate
old eligibility. See the [ordinary membership procedure](docs/MEMBERSHIP-POLICY.md#ordinary-membership-without-source-documents).

Policies requiring private source records have a separate boundary:

Local filesystem and S3-compatible storage support general media and a separate
portable encrypted restricted-evidence adapter. Restricted-evidence HTTP intake
has been exercised only in isolated synthetic fixtures. Native storage remains
for compatibility. **Ordinary evidence intake is deliberately locked on all
installations, including configured native-storage installations.** Only isolated
synthetic fixtures can exercise that workflow. There is no production intake
unlock switch in this release. Do not solicit personal evidence.

Membership policy is owner-versioned: named qualifying events, issuing
organizations or jurisdictions, residency requirements, instructions, effective
dates and review intervals are configuration. Events need not be elections.
Legacy year/primary/runoff policies retain their original meaning. This is a
bounded human-review workflow, not an arbitrary rules engine or automated legal
eligibility determination. See [policy semantics](docs/MEMBERSHIP-POLICY.md),
[storage](docs/STORAGE.md) and [administration](docs/ADMIN-GUIDE.md).

## Trust, privacy and verification

The project separates software verification from an operator's decision to open
a real community. Authorization, MFA, role separation, source integrity,
encrypted storage primitives, backup and recovery are explicitly tested within
their documented scopes. The deterministic source manifest and credential-pattern
screen help prevent private installation material from entering the distribution.

Review the [GitHub Actions results](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions)
for the exact revision you are installing. A passing older run is not proof of
a new release, and automated checks do not establish that no unknown security
vulnerabilities or secrets exist.

Live provider authorization, real-world membership policy review, manual
assistive-technology testing and complete independent restricted-evidence
recovery remain separate acceptance requirements. Ordinary restricted-evidence
intake stays locked. Do not solicit personal evidence.

## Documentation

| Topic | Guide |
|---|---|
| System, deployment, entities and lifecycle diagrams | [Architecture](docs/ARCHITECTURE.md) |
| Hosting options and deployment contract | [Hosting matrix](docs/HOSTING-MATRIX.md) |
| Download and source verification | [Download and verify](docs/DOWNLOAD-AND-VERIFY.md) |
| First install and prerequisites | [Quickstart](docs/QUICKSTART.md), [Installation](docs/INSTALLATION.md) |
| Environment and safe defaults | [Configuration](docs/CONFIGURATION.md) |
| Workers, monitoring, backup, upgrade and recovery | [Operations](docs/OPERATIONS.md) |
| Privacy, retention, deletion and TLS | [Security/privacy](docs/SECURITY-PRIVACY.md), [SECURITY](SECURITY.md) |
| Local/S3 media and restricted evidence | [Storage](docs/STORAGE.md) |
| Local encrypted evidence capture and database verification | [Offline capture guide](docs/OFFLINE-EVIDENCE-CAPTURE.md) |
| Data transfer and corresponding source | [Portability](docs/PORTABILITY.md) |
| Reader/member/contributor journeys | [User guide](docs/USER-GUIDE.md) |
| Staff, owner and launch/reclose controls | [Admin guide](docs/ADMIN-GUIDE.md) |
| Record performed checks and choose an opening schedule | [Owner readiness](docs/OWNER-READINESS.md) |
| Optional providers and honest unavailable states | [Integrations](docs/INTEGRATIONS.md) |
| Building, isolated checks and contributing | [Development](docs/DEVELOPMENT.md), [CONTRIBUTING](CONTRIBUTING.md) |
| Release gates and evidence limitations | [Release checklist](docs/RELEASE-CHECKLIST.md), [Changelog](CHANGELOG.md) |
| Current candidate, remaining gates and reproducible checks | [Release status](docs/RELEASE-STATUS.md), [Test evidence](docs/TEST-EVIDENCE.md) |

Architecture diagrams use Mermaid, rendered by GitHub. They describe implemented
relationships and safety gates, not proof of provider approval or legal compliance.

## Created by humans and AI, together

This platform was conceived and built through collaboration between:

- **[Stephen C. Webster](https://futurespeak.ai/about)** — Founder of
  FutureSpeak.AI, project creator and human project lead. Stephen established
  the civic mission, directed the architecture and editorial requirements,
  made product decisions and supervised implementation and verification.
- **[ChatGPT](https://chatgpt.com/) (OpenAI)** — AI development collaborator and
  co-creator in the practical engineering sense, contributing to architecture,
  software implementation, testing, code review, release verification and
  technical documentation under human direction.

**Additional implementation contribution:** Replit Agent.

The collaboration is intentionally disclosed. AI assistance is not a substitute
for human accountability, independent review or tested evidence. These credits
describe the creation process; they do not imply AI legal authorship,
an endorsement by OpenAI or Replit, or a transfer of copyright.
See [licensing and attribution](docs/LICENSE-AND-ATTRIBUTION.md) for the full
project credits and third-party notices.

## Contribute

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the
[development guide](docs/DEVELOPMENT.md). Use
[GitHub Issues](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/issues)
for reproducible bugs and proposals. Report security issues privately according
to [SECURITY.md](SECURITY.md). Never submit production credentials or personal
membership records in a public issue.

## License

Original application code: **GNU Affero General Public License v3.0 only
(AGPL-3.0-only)**. Commercial operation is permitted subject to the license.
Preserve applicable notices and offer corresponding source as required.
Third-party components retain their respective licenses.

[Full license](LICENSE) · [Notices](NOTICE.md) ·
[Licensing and attribution](docs/LICENSE-AND-ATTRIBUTION.md)

Software ownership is not a promise of perpetual hosting, support, updates,
security maintenance or optional-provider availability.

**A project of [FutureSpeak.AI](https://futurespeak.ai/).**
