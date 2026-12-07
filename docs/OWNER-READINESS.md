# Owner readiness and opening

The owner readiness screen records the operator's actual verification work and
controls the earliest permitted opening date. It does not run the checks for the
operator and is not an independent certification. No readiness approvals are
seeded during installation or upgrade.

## Before recording a result

Use an activated owner account with enrolled MFA and current-session proof. Keep
the community closed while changing readiness evidence or its opening schedule.
Both controls recheck current ownership and serialize against the opening action.
An administrator who is not an owner cannot use these controls.

Configure `APP_REVISION` to the exact deployed source identity. Use a full Git
commit SHA, or `sha256:` plus the verified public-source manifest's tree digest
when installing an archive without Git metadata. Use the same value for matching
web and worker services. Blank, placeholder or mutable revision labels cannot
qualify a check as verified. See [Configuration](CONFIGURATION.md).

## Six required checks

| Check | Evidence the operator should record |
|---|---|
| Candidate security | Actual current-candidate MFA, authorization, role separation and upload-integrity results, with a traceable test report |
| Prelaunch acceptance | Closed-state bypass checks, registration/consent boundaries and an isolated opening/reclosing exercise |
| Directory freshness | Current authoritative sources and review dates for the enabled directory; explain any intentionally unused scope |
| Human accessibility | Actual human assistive-technology observations and resolved blockers; automated scans alone do not satisfy this item |
| Operator facts | Reviewed publisher/operator identity, contact routes, adopted policies and operational responsibilities |
| Deployment and persistence | Actual intended environment, configuration, persistent media/database behavior and recovery evidence |

The identifiers remain stable for compatibility: `candidate-security`,
`prelaunch-acceptance`, `directory-freshness`, `human-accessibility`,
`operator-facts` and `private-deployment`. The last identifier applies to an
operator's reviewed deployment; its name does not require a particular host.

Open the owner readiness screen, select the check and record its actual status.
For a verified result, supply a substantive description, a traceable evidence
reference, the actual observation time and the exact tested source revision.
Explicitly attest that the described check was performed. Store detailed logs and
reports in protected operator-controlled storage; avoid personal data, passwords,
authentication links and provider secrets in the evidence text.

Use **Failed**, **Blocked** or **Not tested** when appropriate, with the next
action. Do not mark an item verified merely to dismiss a warning. An operator's
record remains an operator assertion even when the application validates its
format, freshness and revision. Retain the underlying evidence for review.

Each saved record advances its version and is audited. A stale screen cannot
silently replace another owner's update; reload before retrying a conflict.
Upgraded historical rows without explicit attestation and reference do not
automatically satisfy the new recording requirements.

## Earliest opening date

While the community is closed, the owner can set a valid earliest-opening
timestamp. The interface converts the entered date/time to an explicit timestamp
and displays the saved schedule. Changing it advances the access-state version
and records an audit entry. It never opens the community, schedules an automatic
opening or changes member approval.

An installation may carry an initial `openingNotBefore` in protected private
configuration. After an owner saves a schedule, the recorded installation state
is authoritative. Use the owner control for subsequent changes rather than
editing database rows.

## Open, review and reclose

Opening remains a separate owner action with current-session MFA and the typed
confirmation **OPEN COMMUNITY**. The server requires that the earliest date has
arrived and that all six checks have explicit, traceable, attested verified
records for the configured source revision. Each observation must be less than
seven days old and cannot be in the future. A new code revision requires fresh
applicable verification; changing an environment variable is not a substitute for
performing it.

The normal membership policy, verified identity, review, separate approval,
restrictions and visibility checks still apply after opening. Opening does not
enable source-document intake, email/social delivery, OAuth or payments.

The owner can reclose with **RECLOSE COMMUNITY**. Reclosing does not require
readiness evidence or waiting for a future date; subsequent non-administrator
requests use the closed state. Reclose before revising readiness or schedule
records, then review the applicable checks before another explicit opening.

## Verification scope

The isolated ordinary-runtime acceptance fixture exercises these owner actions
using fictional attestations that are clearly labeled as test data. It verifies
that nonowners and sessions without completed MFA cannot record or open; missing,
stale, future-dated, wrong-revision and conflicting evidence is refused; a future
schedule blocks opening; and only a complete eligible set permits an explicit
open/reclose round trip. Those fictional receipts never certify a live operator
or replace the six real-world checks above. Consult the exact candidate's CI
result for execution status.
