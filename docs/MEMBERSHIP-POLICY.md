# Operator-configured membership policy

Membership policy is versioned operator configuration. The public distribution
has no adopted group, jurisdiction or eligibility event list. Source-evidence
intake remains locked outside the existing disposable synthetic fixture; policy
configuration does not enable source uploads or source reads.

## Ordinary membership without source documents

An ordinary installation can accept applications under an explicitly configured,
currently effective policy with both `participationRequired` and
`residencyRequired` set to `false`. No such policy is automatically adopted for an
installation. The operator remains responsible for whether this policy is
appropriate for their community.

1. Configure the initial policy using the protected operator procedure in
   [Configuration](CONFIGURATION.md), or version it through the authorized owner
   interface. Disable both evidence requirements intentionally; explain the
   membership policy in the instructions. New versions invalidate earlier reviews.
2. The applicant registers and verifies control of their email, then opens
   `/account/eligibility`. This form requests membership-review consent only. It
   does not ask for an address, participation history, record ownership, redaction
   attestation or document uploads.
3. The applicant submits the draft. The owner assigns an eligible reviewer; the
   applicant cannot review their own application. The reviewer must be an active,
   authorized account with enrolled MFA and current-session proof.
4. The assigned reviewer inspects and accepts the submitted application. Both
   evidence categories are recorded as not required by this policy. A stale
   revision, stale policy, future/expired policy or unassigned review is refused.
5. An administrator separately approves membership. Approval alone does not open
   a closed community. The owner controls opening through the existing reviewed
   launch procedure.

A real member still needs a working email-verification path or a supported
provider that establishes verified identity. Turning off a registration setting
does not manufacture verified identity. Automated tests set this prerequisite
only for exact fictional accounts in a disposable database; they do not prove
real delivery or provide an operator shortcut around identity verification.

All ordinary source-document endpoints remain unavailable. An application with
any source row, including a deleted row, or stored participation-record details
cannot enter this document-free review path. Reviewer queues and assignment lists
exclude such cases. A new policy requiring evidence immediately stops ordinary
applications and invalidates prior eligibility; changing it back does not revive
an old acceptance. Withdrawal remains available and returns membership to pending.

## Supported requirements

Schema version 2 supports two independent evidence requirements:

- **Participation:** a minimal redacted record showing the applicant participated
  in **one** operator-configured event. An event has a stable identifier, public
  label, optional cycle or period, and optional required issuing jurisdiction or
  organization. Events need not be elections. When an issuer is specified, the
  submitted issuer must match it exactly; reviewers still examine the evidence.
- **Residency:** evidence of current residence in an operator-specified
  jurisdiction. The operator supplies instructions describing the boundary and
  acceptable evidence. The application never infers residency from a postal
  address or automatically matches personal records.

The operator supplies the group label and instructions for each category.
Instructions are displayed to applicants and reviewers; they are not executable
rules. A disabled evidence requirement refuses uploads for that category.
Participation claims are also refused when participation is not required, to
avoid collecting unnecessary details.

Reviewers see the current requirements beside the application. Disabled
categories are shown as **Not required by this policy**, without decision
controls. The server records those categories as satisfied with the explicit
`not-required` reason; a stale client cannot turn a disabled category into a
denial or correction criterion. This does not bypass the assigned reviewer's
manual save, including when the policy requires no evidence images.

The owner editor supports named events, optional cycles and issuing jurisdictions,
evidence instructions, effective dates and review intervals. It requires a reason
and explicit acknowledgement that earlier eligibility is invalidated. Owner-only
authorization, active-account checks and current-session MFA remain server-side.
The trusted offline configuration command applies the same strict policy schema
and appends a version under an exclusive policy-table lock.

This is a bounded human-review workflow, not an arbitrary rule language or a legal
eligibility determination. It does not add automatic profiling, voting-history
lookups, geographic boundary verification, per-person waivers or a new staff role.
Case-specific assigned reviewers, no self-review, independent appeals, structured
reasons and separate administrator membership approval continue to apply.

## Effective dates and re-verification

`effectiveFrom` and `effectiveUntil` are optional ISO 8601 timestamps with a
timezone (`null` means unbounded). The start is inclusive and the end is exclusive.
`renewAfterDays` is an optional integer from 1 to 3660. An accepted review remains
eligible until the earlier of its renewal deadline or the policy end.

Every authenticated request resolves eligibility again from the latest policy and
the latest application. The current policy must be well formed and effective;
the application must match its version, have an accepted review, satisfy each
required outcome and select a configured event when participation is required.
The review cannot predate the policy's effective start or lie in the future.
Expired eligibility cannot be revived by an old session or a membership row that
still says `approved`. Re-approval is refused until a new application and review
satisfy the current policy. No worker or notification delivery is needed to
enforce the deadline.

**A newly saved version immediately supersedes all earlier versions.** Saving a
future-effective version suspends eligibility until it starts and new reviews
are completed; it does not schedule a seamless transition from an older policy.
The owner editor warns about this before confirmation. Policy changes never
open the community or confer a role.

Inactive policies prevent new applications, uploads, submissions and decisions.
Existing withdrawal/deletion remains possible, and appeal handling retains its
existing access and fixture restrictions. A policy deadline does not resurrect
deleted source records or extend their independent 30-day access limit.

## Compatibility and migration

Migration `033-generic-eligibility-policy.sql` adds nullable `qualifying_event_id`
to applications. It does not rewrite stored policies, historical event fields,
review decisions or source evidence.

The strict legacy schema (`years`, `participationRequired`, `residencyRequired`,
`municipality`, `party`) still parses. Runtime normalization represents each
configured year as its original primary and runoff events, retains the exact
group label and municipal-limits instructions, and adds no new time limit.
Legacy application requests continue to require a matching year, event type,
group, participation attestation and record jurisdiction. The updated interface
can select the equivalent normalized event; the server also retains the original
legacy fields in that new application. Historical accepted rows with no generic
event identifier are checked against the original year and primary/runoff type.

A generic version-2 policy never falls back to legacy parsing when malformed.
Unknown fields, duplicate event identifiers, missing required booleans, missing
required events, invalid timestamps and unsupported schema versions are rejected.
A generic application cannot substitute legacy election fields for a configured
event. An invalid policy found in storage denies eligibility, including for an
already approved account.

## Verification scope

The pure policy tests exercise legacy compatibility, named non-election events,
issuer restrictions, malformed/downgraded schemas, no-evidence policies,
effective-date boundaries, renewal expiry, required outcomes and superseded
versions without accessing an installation.

The native runtime/upgrade harness also exercises this ordinary document-free
workflow in production mode **without** the synthetic-intake flag: real API
application, assigned MFA review, separate approval, a member contribution after
the disposable installation's opening prerequisite, policy invalidation and
source-linked-case refusal. The helper asserts that source upload/download stay
locked. Refer to the exact commit's CI result before claiming this scenario passed.

The existing isolated local/S3 HTTP/PostgreSQL fixture now also includes a neutral
event application, unnecessary-category rejection, actual encrypted participation
evidence, assigned review, separate membership approval, request-time renewal,
malformed stored-policy denial, version invalidation and inactive-policy refusal.
Its local-browser branch drives the owner policy editor and applicant event
selection through the actual authorized API, and checks that reviewers see the
policy instructions and disabled-category explanation. An actual API request
attempts to deny a disabled category and verifies the recorded `not-required`
outcome. These synthetic scenarios do not
approve an operator's real policy, prove provider retention or unlock real intake.
