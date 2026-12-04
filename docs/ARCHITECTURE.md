# Architecture

## Runtime and boundaries

This is a TypeScript pnpm workspace: React 19/Vite 7/Tailwind 4 frontend, Express 5
API, PostgreSQL and a durable Node worker. In production, the web/API process
serves compiled frontend assets and same-origin `/api` requests. Native Better
Auth owns local authentication tables. Application queries primarily use `pg`
and parameterized SQL. Drizzle dependencies do not make `drizzle push` the
supported migration command.

Core operation does not require an upstream account, identity SaaS or telemetry.
Optional providers are operator-configured dependencies, never silently required
for reading or local editorial work. External actions default off.

## System context

The worker's durable queue is distinct from a browser session. Expired leases
are recovered; uncertain external-effect attempts require review instead of
blind replay.

```mermaid
flowchart LR
  Queued[Persisted due job] --> Claim[Transactional lease claim]
  Claim --> Guards[Recheck configuration permissions and suppression]
  Guards -->|allowed| Attempt[Adapter attempt]
  Guards -->|not allowed| Held[Blocked or review state]
  Attempt --> Success[Persisted completion]
  Attempt -->|safe transient failure| Retry[Delayed queued retry]
  Retry --> Claim
  Attempt -->|uncertain external effect| Review[Needs review]
  Crash[Expired running lease] --> Review
```

```mermaid
flowchart LR
  Reader[Guest or account browser] --> Origin[Operator HTTPS origin]
  Staff[Authorized staff browser] --> Origin
  Origin --> Web[Express API and built React website]
  Web --> DB[(Independent PostgreSQL)]
  Web --> Media[Local or S3 general media]
  Worker[Supervised durable worker] --> DB
  Worker --> Media
  Worker -. explicitly enabled .-> Providers[SMTP social payment providers]
  Web -. optional configured login .-> IdP[OAuth identity providers]
  Web -. intake locked .-> Evidence[Encrypted restricted evidence vault]
  Evidence --> EvidenceLocal[Dedicated local filesystem]
  Evidence --> EvidenceS3[Dedicated S3 bucket and prefix]
```

## Long-running deployment

```mermaid
flowchart TB
  Internet --> TLS[TLS reverse proxy]
  TLS --> Web[Non-root web service]
  Migrator[Explicit one-shot migration process] --> PG[(Persistent PostgreSQL)]
  Web --> PG
  Worker[Separate supervised worker] --> PG
  Web --> Files[(Persistent media)]
  Worker --> Files
  Web --> Private[(Protected private configuration)]
  Worker --> Private
  Operator[Offline operator CLI] --> Backups[(Protected backup destination)]
  PG --> Operator
  Files --> Operator
  Evidence[(Separate encrypted evidence)] --> Operator
```

A browser does not run the scheduler. Optional in-web polling only runs while its
Node process is awake. On a self-managed server, supervise web and worker as
separate services and restart failed processes. Do not run old and new binaries
against a migrating authentication schema. Restrict direct backend/database ports.

Evidence keys reside separately from source, media, evidence and backup storage.
The operator utility exports encrypted evidence envelopes, but its database,
general-media and runtime-configuration payloads are not encrypted as a complete
bundle. Whole-bundle encryption and protected recovery custody remain operator
responsibilities. The current evidence restore path quarantines references and
retains ciphertext in the protected backup; it does not reactivate evidence.

## Main entities

```mermaid
erDiagram
  AUTH_USER ||--o{ SESSION : authenticates
  AUTH_USER ||--|| MEMBERSHIP : has
  SESSION ||--o| MFA_PROOF : verifies
  AUTH_USER ||--o{ CONTENT : authors
  CONTENT ||--o{ CONTENT_REVISION : retains
  CONTENT ||--o{ DISCUSSION_COMMENT : discusses
  AUTH_USER ||--o{ MEDIA : owns
  CONTENT }o--o{ MEDIA : references
  AUTH_USER ||--o{ ELIGIBILITY_APPLICATION : requests
  ELIGIBILITY_POLICY ||--o{ ELIGIBILITY_APPLICATION : versions
  ELIGIBILITY_APPLICATION ||--o{ ELIGIBILITY_SOURCE : restricts
  CIVIC_BODY ||--o{ CIVIC_SOURCE : identifies
  CIVIC_SOURCE ||--o{ SOURCE_VERSION : reviews
  CIVIC_BODY ||--o{ MEETING_OCCURRENCE : schedules
  MEETING_OCCURRENCE ||--o{ PRIVATE_PREPARATION : contextualizes
  CIVIC_OFFICE ||--o{ OFFICE_TERM : distinguishes
  CIVIC_OFFICE ||--o{ CANDIDACY : tracks
  CIVIC_OFFICE ||--o{ TOWNHALL_QUESTION : concerns
  TOWNHALL_QUESTION ||--o{ TOWNHALL_REPLY : receives
  JOB ||--o{ MAIL_DISPATCH : attempts
  MAIL_DISPATCH ||--o{ FEEDBACK_EVENT : correlates
```

This is a conceptual relationship diagram, not a complete SQL schema listing.
Follow explicit SQL foreign keys and purpose-specific authorization in source.
General media, confidential editorial attachments and eligibility evidence are
different purposes, not one publicly accessible bucket.

## Account and opening states

```mermaid
stateDiagram-v2
  [*] --> Registered
  Registered --> EmailVerified: verified control of email
  EmailVerified --> EligibilityDraft: only supported isolated fixture
  EligibilityDraft --> Submitted: evidence and consent checks
  Submitted --> CorrectionRequested
  CorrectionRequested --> EligibilityDraft
  Submitted --> EligibilityAccepted: independent reviewer decision
  Submitted --> Denied
  EligibilityAccepted --> MemberApproved: separate administrator decision
  MemberApproved --> ActiveCommunityAccess: global opening plus current gates
  ActiveCommunityAccess --> ClosedAccess: owner recloses
  EligibilityDraft --> Withdrawn
  Submitted --> Expired
```

Ordinary intake is locked: the diagram describes installed lifecycle logic, not
an available real-evidence service. Ownership, MFA, newsletter consent, eligibility,
member approval and global opening are separate conditions. Policy changes can
invalidate prior eligibility. Suspension and deletion remain separate lifecycles.

## Role authorization

```mermaid
flowchart TD
  Request --> Session[Current authenticated session]
  Session --> Restriction[Current account restriction and launch gates]
  Restriction --> Role[Current database role]
  Role --> Proof[Session MFA when privileged]
  Proof --> Scope[Record ownership visibility and authority scope]
  Scope --> Decision{Allowed?}
  Decision -->|yes| Execute[Transactional action and audit]
  Decision -->|no| Deny[Bounded denial; no side effect]
```

Owner is not an exemption from all content/privacy purposes. Moderators do not
automatically acquire finance or confidential evidence access. Preview is a
separate bound, expiring read-only grant: selecting a preview role never changes
the account's actual roles or permits writes.

## Article lifecycle

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> InReview: author submits
  InReview --> Draft: requested correction
  InReview --> Approved: authorized review
  Approved --> Scheduled: schedule
  Approved --> Published: publish
  Scheduled --> Published: worker and current permission checks
  Published --> RevisedDraft: edit creates reviewed revision path
  RevisedDraft --> InReview
  Published --> Moderated: authorized moderation
```

Articles and forum discussions share persistent discussion context. Current
readable parent state controls child visibility; private/deleted parents must not
leak replies. Files and history are not made public solely by an old reference.

## Civic record flow

```mermaid
flowchart LR
  Body --> Source[Manual reviewed source or supported import]
  Source --> Version[Version and evidence review status]
  Version --> Occurrence[Actual meeting occurrence]
  Occurrence --> Prep[Private preparation and notes]
  Prep --> Report[Draft sourced article]
  Report --> Editorial[Real editorial review]
  Occurrence --> Question[Related townhall question]
  Office --> Term[Officeholder term]
  Office --> Election[Election and candidacy]
  Term --> Authority[Independently reviewed response authority]
  Election --> Authority
  Authority --> Reply[Attributed official staff or campaign reply]
  Question --> Reply
```

A URL is not an operational feed. Date-only/unknown-time meetings do not become
midnight or all-day events; recurrence must not fabricate occurrences. Source
review, successful fetch and notice publication are different facts. Sending,
receipt and response are distinct from private preparation.

## Email and notifications

```mermaid
flowchart LR
  Event --> InApp[Scoped in-app notification]
  Event --> Consent{Current email permission?}
  Consent --> Queue[Durable queued job]
  Queue --> Dispatch{Recheck permission and suppression}
  Dispatch --> SMTP[SMTP acceptance attempt]
  SMTP --> Metadata[Stable delivery metadata]
  Callback[Authenticated native Postmark or separate signed relay] --> Correlate[Recipient delivery event identity checks]
  Metadata --> Correlate
  Correlate --> Transaction[Atomic feedback and suppression]
  Transaction --> Dispatch
```

SMTP acceptance is not inbox delivery. Native Postmark uses Basic authentication;
the separate relay uses HMAC. A failed persistence transaction must not receive a
false success acknowledgment. Temporary deferral differs from permanent suppression.

## Storage and durable work

```mermaid
flowchart TD
  Upload --> Purpose{Purpose}
  Purpose --> General[General media adapter]
  General --> Local[Persistent filesystem]
  General --> S3[S3-compatible object store]
  Purpose --> Lock[Restricted intake remains locked]
  Lock -. isolated synthetic intake only .-> Restricted[Authenticated envelope vault]
  Keys[Separately protected keyring] --> Restricted
  Restricted --> PrivateLocal[Dedicated local evidence directory]
  Restricted --> PrivateS3[Dedicated S3 evidence bucket]
  PG[(Jobs in PostgreSQL)] --> Claim[Transactional SKIP LOCKED claim]
  Claim --> Validate[Approved snapshot and current authority]
  Validate --> Attempt[Bounded attempt]
  Attempt --> Success[Confirmed result]
  Attempt --> Retry[Explicit retryable rejection]
  Attempt --> Review[Ambiguous outcome needs review]
```

Deletion is durable work with visible failure/retry status. Database backups alone
do not contain file bytes. Restore must preserve relationships and checksums and
must not replay pending external work automatically.

Restricted evidence uses a separate ciphertext-only transport contract. The vault
binds each encrypted object to its installation namespace and reconstructed case
context; application routes remain responsible for actor and record permissions.
Local atomic publication and S3 conditional creation never overwrite sealed bytes.
The optional native adapter preserves explicitly configured legacy reads/deletion;
it is not a dependency of local/S3 storage and is not a plaintext recovery fallback.

Ordinary intake has no enable switch. Assigned-case reviewer controls, immutable
decision/appeal history, authenticated audit/deletion history and legally adopted
retention remain incomplete. The existing recovery quarantine does not pass full
evidence-restoration acceptance. See [storage](STORAGE.md) and
[evidence security](EVIDENCE-SECURITY.md) for configuration and threat boundaries.
