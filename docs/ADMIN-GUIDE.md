# Staff, administration and owner guide

The normal administrative entry is `/admin`; eligibility review also has
`/admin/eligibility`. Visibility follows current roles and session MFA. Disabled
modules and a closed installation can restrict navigation. Do not infer a role's
authorization from a visible heading alone.

## Responsibilities

| Perspective | Permitted purpose and limits |
|---|---|
| Contributor/author | Own drafts/files, submission and own labeled Insights; cannot self-publish merely by authorship |
| Editor | Review/revise/schedule/publish within current permissions; preserve source/version review resets |
| Moderator | Content/community restrictions, review queues and appeals; no automatic finance/evidence access |
| Civic researcher/reviewer/organizer | Scoped sources, directory, occurrences, preparation/participation and review; no identity verification by assumption |
| Verified respondent | Office/term/candidacy-scoped replies with explicit official/staff/campaign attribution |
| Administrator | Current operational queues/people/settings within permissions, with session MFA |
| Owner | One-time activated owner; configuration, role delegation and explicit opening/reclosing with current-session MFA |
| Advertiser/support manager | Available scoped financial/advertising workflows; not an automatic general administrator role |
| Suspended/appealing account | Restricted access and permitted appeal/correction/deletion paths; no ordinary write bypass |

Module controls, people/eligibility, publishing/editorial, moderation/community,
organizing/civic, directory/pages, files, money/support, advertising, social/email,
audit/jobs and settings are distinct operational areas. Check their actual scoped
lists, detail forms, pagination, errors and server decisions.

## Owner setup and facts

Owner activation requires the one-time configured secret and verified native MFA.
First registration never becomes owner automatically. Record your own:

- Legal operator/publisher, monitored contact routes and applicable address.
- Privacy, retention, provider-copy and backup/deletion responsibilities.
- Reviewers, appeal paths and operational escalation contacts.
- Adopted content/member rules and effective versions.
- Payee, provider and external-communications permissions before enabling them.

No bundled example is an approved legal identity, payee, policy or live contact.
Keep missing facts visibly missing rather than inventing them.

## Eligibility and opening

Initial eligibility policy can be configured offline through the documented
operator command; owner UI supports subsequent versioning. Named qualifying
events, issuer or jurisdiction, residency, effective dates and review intervals
are configuration. Legacy election-shaped policies retain their original meaning.
Policy changes invalidate earlier eligibility. Email control, evidence acceptance,
administrator approval, native MFA and global opening remain distinct.

Ordinary evidence intake is **locked on all hosts**. Its isolated fixture gate is
not a production switch. Do not collect real applicant records or treat a native
storage credential as permission to start intake.

An explicit active policy requiring neither participation nor residency evidence
supports ordinary document-free applications. The applicant consents and submits,
the owner assigns an independent authorized reviewer, that reviewer uses current
MFA to record a decision, and an administrator separately approves membership.
Source endpoints stay locked. See the [membership procedure](MEMBERSHIP-POLICY.md#ordinary-membership-without-source-documents).

Use the owner launch/reclose controls only after the installation's review gates
are satisfied. Opening is an explicit current-MFA owner action, not a calendar
date, registration event, configured provider or software update.

The [owner readiness workflow](OWNER-READINESS.md) records performed checks and
the earliest permitted opening date. Both require current ownership and MFA,
retain an audit trail, and leave the community closed. Verified records must
match the configured `APP_REVISION`; the application never seeds approvals.

## Civic maintenance and authority

Maintain stable body, office, term, source/version and meeting IDs. Preserve
cancellations, conflicting sources, unknown timestamps and combined windows.
Source review date is not successful fetch time. New source versions reset review
where required. Do not invent recurrence-based occurrences.

Townhall identities distinguish offices, current occupants/terms, elections,
candidacies and authorized staff/campaign capacity. Independent evidence review
is separate from granting reply authority. Context changes must invalidate stale
authority at authorization time, including existing sessions. Historical replies
retain their original attribution. Actual outreach is separate from a draft.

## Providers, finance and operations

Saved provider configuration is not verified operation. Review actual job/detail
status, consent and suppression; uncertain publication requires human review.
Temporary email deferral differs from a complaint/permanent suppression.
Money/advertising status and measurable aggregates must not be presented as
confirmed revenue, audience reach or lawful targeting without applicable evidence.

Review audit/jobs, backups and restoration reports regularly. A successful backup
does not prove recovery. Treat exports as private records, not public source.
