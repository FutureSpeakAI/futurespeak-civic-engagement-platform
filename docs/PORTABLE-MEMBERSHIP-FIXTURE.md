# Portable membership fixture integration (development only)

The existing applicant workflow can now use local or S3 restricted
evidence through authenticated same-origin PUT uploads in the original
disposable Unix-socket test guard. No signed upload/download link or
general-media fallback exists on this path. Bytes are size/type checked,
decoded, re-encoded without image metadata, encrypted and sealed;
database metadata records the cleaned digest and byte count. Exact
duplicate upload reconciliation is conditional; changed content or a
deleted state cannot overwrite sealed evidence. No ordinary runtime
intake-enable switch exists.

The additive migration installs reviewer assignments, recorded review
decisions and minimal structured appeals. Reviewer queue, inspection,
source reads and decisions require an assigned case and current-session
MFA/owner-or-administrator privilege. Owners can view minimal assignment
metadata and assign or revoke an active MFA-enrolled reviewer. Existing
unassigned cases are default-denied to staff; do not infer assignments
for an existing installation. The applicant can read their own current
source after verified identity. Self-review is refused. Decisions are
append-only through these application actions, not immutable against a
database administrator; cryptographic audit anchoring is not yet present.
Appeal resolution requires an assigned reviewer different from the
original decision maker. Reopening requires new review, never restores
deleted evidence or grants automatic admission.

The fixture backend and assignment/appeal writes remain guarded by
isolatedEligibilityFixture. Runtime keys are provisioned separately in
the disposable fixture, not committed. The existing native adapter
remains for legacy keys. The ordinary operator backup explicitly refuses
live portable references until its DB checkpoint and authenticated
encrypted recovery workflow are integrated; do not publish a partial
backup as verified. Physical backup purge, durable latest-ledger storage,
whole-installation recovery orchestration and production key-management approvals remain
separate gates. No private installation migration or real intake is
authorized by this work.

The synthetic review UI now exposes case assignment/revocation and structured
appeals. Assignment metadata is owner-only and excludes evidence contents;
review queues and inspect queries are session-identity scoped. The local
browser fixture serves the exact built static assets with actual same-origin
API calls and the synthetic identities' real authentication cookies. No API
responses are mocked. This is still not a production intake or real-data review
interface; ordinary writes remain guarded.

The [generic membership policy](MEMBERSHIP-POLICY.md) provides configurable
qualifying events, group/jurisdiction labels, effective dates and re-verification
intervals. Existing policies retain their meaning. The extended fixture drives
the owner editor and applicant event selection through actual APIs, checks
issuer constraints and refusal of unnecessary evidence, and verifies that an
already-approved session loses eligibility when its review expires or its
policy is superseded. These checks never enable ordinary-runtime intake.

The [streaming recovery](BOUND-EVIDENCE-BACKUP.md) fixture uses actual exported
PostgreSQL snapshots and pg_dump/pg_restore streams. A second quarantined DB
covers live, expired, pending, deleted and orphaned evidence together, including
all metadata references and durable tombstones. Every namespace is distinct;
no restored web/worker is started. Historical preview grants and sessions are
revoked, active contact permissions suspended, queued external work quarantined,
and the restored community closed. These are acceptance scenarios executed by
CI, not proof that a particular operator has completed a production drill.

Further dispatch checks exercise current approval, policy/review validity,
community closure, email/category consent, recipient identity and content
visibility. Competing policy insertion and member/email changes must wait for
the dispatch transaction. The real worker cancels ineligible member notices and
digests while leaving transactional authentication/newsletter delivery controls
intact. No SMTP service or external transport is enabled.

The distinct-role scenario enrolls separate editor, moderator and organizer
identities through native MFA and ordinary membership/review/approval APIs. It
checks editorial publication and stale revisions, private draft isolation,
moderation and appeals, participant-only event locations, consent-aware rosters,
waitlist promotion and volunteer confirmation. Its deliberate launch-state SQL
prerequisite applies only inside the already guarded disposable test DB and is
always reclosed; it does not test or grant a real operator's launch approval.
