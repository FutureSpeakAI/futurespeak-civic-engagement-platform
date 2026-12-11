# FutureSpeak Civic Engagement Platform

![FutureSpeak Civic Engagement Platform — independent community infrastructure](docs/civic-platform-banner.svg)

**The public square belongs to the public.** We built this software for people who want to publish local news, make public information easier to find, talk to their neighbors and organize around shared concerns without entrusting their entire community to somebody else's platform.

[Explore the project](https://futurespeak.ai/civic) · [Visit Blue Hive](https://bluehive.network/) · [Quickstart](docs/QUICKSTART.md) · [Release status](docs/RELEASE-STATUS.md)

> **Developer preview:** You can evaluate the software on independent infrastructure with synthetic data. Public v1.0 acceptance is incomplete, and real restricted-evidence intake remains locked. See the release status before opening any community.

## One local project became a platform for others

Blue Hive is an independent civic publication in Bee Cave, Texas. Its founder, former investigative journalist Stephen C. Webster, wanted residents to be able to find local public information, understand who represents them and participate in the decisions that affect their lives. The project combines journalism and civic reference with a planned community discussion and organizing space.

As that work developed, we realized the software could be useful to another newsroom, neighborhood association or civic organization without requiring it to adopt Blue Hive's identity, politics or policies. We separated the reusable code from the local installation, and that became the FutureSpeak Civic Engagement Platform. Blue Hive is the local publication; this repository is the reusable software. Its public journalism and civic resources are for everyone, while its planned organizing community has its own purpose and opening decisions.

```mermaid
flowchart TD
  A["Blue Hive: local journalism and civic reference"] --> B["Reusable software developed from the project"]
  B --> C["FutureSpeak Civic Engagement Platform"]
  C --> D["Independent newsroom"]
  C --> E["Neighborhood association"]
  C --> F["Civic organization"]
  D --> G["Own identity, policies, accounts and data"]
  E --> H["Own identity, policies, accounts and data"]
  F --> I["Own identity, policies, accounts and data"]
```

This diagram illustrates possible independent installations, not a hosted network or a list of current customers. Visit [Blue Hive](https://bluehive.network/) to see the public editorial project; it does not establish that the reusable platform or every community feature is production-ready.

## What can you build with it?

| If you want to… | The software gives you… |
|---|---|
| Publish a local news site | Article authoring, editorial review, revisions, media and publication workflows. |
| Help residents understand government | Source-linked civic reference, official directories, meetings and records. |
| Host a community conversation | Discussion, comments, moderation, reporting and appeals, with local account permissions. |
| Help people take part | Private public-comment and records-request preparation, meeting notes, initiatives and events. Drafting or exporting does not send anything. |
| Operate your own organization | Configurable identity, roles, membership policies, two-factor authentication and explicit owner opening decisions. |
| Keep control of your infrastructure | An independent database, persistent storage, a supervised worker, backups and documented recovery. |

The software starts closed and without a preset local identity or membership policy. External delivery and payments are optional and disabled by default, and private source-document intake remains disabled. You decide who operates your installation, and you are responsible for its lawful, secure operation.

## How it works

```mermaid
flowchart LR
  A["Readers and authorized staff"] --> B["Your HTTPS website and API"]
  B --> C["Your PostgreSQL database"]
  B --> D["Your persistent media storage"]
  E["Your separately supervised worker"] --> C
  E --> D
  E -. "only if configured and verified" .-> F["Optional external providers"]
```

No FutureSpeak account or central participant registry is required. The source is released under AGPL-3.0-only, with the applicable source and notice obligations, and the project documents the reference Linux and Docker Compose paths. It is not a hosted service or a guarantee of production readiness.

For a fuller picture of the software, read the [user guide](docs/USER-GUIDE.md), [architecture](docs/ARCHITECTURE.md) and [administration guide](docs/ADMIN-GUIDE.md).

---

## Technical reference and installation

Self-hosted publication, discussion and civic-organizing software powered by the
FutureSpeak.AI application. Each operator runs an independent installation,
database and storage. No central participant registry, license server, paid
identity subscription or FutureSpeak-hosted service is required for the core.

**Developer preview.** Suitable for evaluating a self-hosted installation with
synthetic data. The public v1.0 acceptance gates are still open. Read the
[current release status](docs/RELEASE-STATUS.md) before inviting participants or
describing a capability as production-ready. A source release never opens an
installed community or enables a provider.

**Original code: AGPL-3.0-only.** Commercial operation is permitted subject to the
license. Preserve third-party notices. This is software you may keep and operate;
it is not a promise of perpetual hosting, updates, security support or continued
availability of optional providers. See [licensing and attribution](docs/LICENSE-AND-ATTRIBUTION.md).

## Start here

**Reference environment:** Linux, Node.js 24, pnpm 10.26.1 and PostgreSQL 16+.
Native Linux and Docker Compose have separate automated installation, runtime
and recovery checks. Check the [current commit's workflows](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions)
and [verification scope](docs/RELEASE-VERIFICATION.md); a passing run on an older
commit is not a passing result for the code you downloaded.

For a new local Compose evaluation, use the [generated-secret quickstart](docs/QUICKSTART.md#fast-path-new-compose-installation). Compare [hosting arrangements and their support boundaries](docs/HOSTING-MATRIX.md) before selecting infrastructure.

1. Read the [support and storage limits](docs/STORAGE.md), especially membership evidence.
2. Follow [quickstart](docs/QUICKSTART.md) and [installation](docs/INSTALLATION.md).
3. Set protected [configuration](docs/CONFIGURATION.md); never commit your `.env`.
4. Run explicit migrations; start web and a separately supervised durable worker.
5. Register your own account, enroll an authenticator and use the one-time owner setup.
6. Configure your own organization, contacts and policies. First registration is
   only a member; it does not confer ownership or open the community.

Fresh installations have **no default accounts**, inactive ownership, a closed
community, no enabled external delivery/payments, and locked eligibility intake.
The blank site uses a neutral **Community** identity; the operator chooses its own name, logo, colors, contacts and policy. Source-level project attribution and license notices are preserved. Optional generic demonstration seeding is explicit, not automatic.

## What you can evaluate

- Publication and editorial review, versioned articles and scheduled work.
- Moderated discussions, reporting, restrictions and appeals.
- Civic sources, meeting preparation, directories and organizing workflows.
- Local accounts, authenticator MFA, distinct staff roles and scoped administration.
- Operator-configured membership policies and synthetic local/S3 evidence review.
- Independent media storage, durable jobs, source export and documented recovery.

These capabilities have different operational gates. Provider credentials,
real-world policies and opening a community are installation-specific decisions.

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

## Attribution

- Stephen C. Webster — Project Manager
- ChatGPT (OpenAI GPT-6) — AI Senior Developer (AI-assisted contribution)
- Replit Agent — implementation contributor

The model designation in the requested credit is project-lead supplied attribution,
not independently verified runtime/model provenance. See [attribution](docs/LICENSE-AND-ATTRIBUTION.md).

## Release status

Passing automated checks establish their recorded synthetic scenarios. They do
not establish OAuth approval, live email/social/payment exchange, spoken
assistive-technology acceptance, production ingress security or legally effective
policies. Ordinary restricted-evidence intake remains locked pending complete
operational recovery and acceptance. See the release status for the remaining
work; this preview is not a public v1.0 completion claim.
