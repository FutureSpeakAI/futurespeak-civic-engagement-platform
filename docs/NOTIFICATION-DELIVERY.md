# Member-notification delivery and current access

Queued member activity is reauthorized at dispatch. An earlier opt-in or queued
payload does not override a later closure, revoked membership, changed policy,
expired review or withdrawn notification preference.

Immediate notification mail and digest expansion require:

- An open community.
- An existing account with verified email and active membership status, including
  a timed restriction that has actually expired.
- Administrator membership approval and accepted eligibility under the latest
  policy, including its effective dates and any review deadline.
- Current email consent, matching delivery cadence, enabled activity category,
  and unread activity that the recipient can still access.
- The expected email address, notification ownership, and existing mute/block
  and content-visibility checks.

A background job has no interactive MFA proof. A staff role therefore does not
exempt member-activity emails from these checks. Direct verification, recovery
and newsletter messages keep their own authorization and delivery controls;
they are not converted into member notifications.

Unbound legacy jobs marked as member notifications are cancelled, rather than
using an email address alone as proof of current membership. A suppressed mail
or digest job is marked `cancelled` and its payload is cleared. Existing in-app
notification records are retained under their ordinary visibility controls.
Reopening or reapproval does not automatically retry cancelled mail.

## Concurrent changes

The worker holds the relevant locks through its existing dispatch transaction.
After the recipient feedback lock, notification mail locks and rechecks its job
claim before taking access locks; this preserves account deletion's job-before-
identity order. Digest expansion also rechecks its claimed job.

The access check locks installation state, the policy table, the user, then the
membership row. The policy-table share lock excludes insertion of a newer
policy version; locking only the previous policy row would not. User-before-
membership ordering matches profile and MFA-trigger updates. Closure, policy
version changes, email identity changes, approval changes and email preferences
therefore serialize with this dispatch decision. A concurrent change that waits
for already-authorized provider acceptance cannot recall that message.

The existing visibility query also rechecks notification ownership, unread state,
muting, blocking, categories and content access. This change does not make all
content and interaction history one immutable snapshot or claim that accepted
provider mail can be recalled. Provider suppression and ambiguous-delivery
handling continue to use the existing worker rules.

## Isolated verification

The portable-membership fixture creates a fictional account through the actual
registration/review/approval path and changes approval and preferences through
the HTTP API. It verifies eligible recipients, wrong addresses, cadence,
notification ownership, a private parent, renewal, superseded policy, and unread
digest activity against PostgreSQL. Independent lock probes check that policy
insertion, approval revocation and email changes wait for the dispatch transaction.

Positive checks temporarily expose an open state only within a rollback-only
database transaction. The web process still observes a closed community. Actual
worker ticks cancel closed member mail, digests and unbound legacy notifications;
direct verification/newsletter jobs still reach their own disabled-delivery gate.
No SMTP endpoint or outbound delivery is enabled. These are synthetic dispatch
authorization checks, not evidence of live provider or inbox delivery.
