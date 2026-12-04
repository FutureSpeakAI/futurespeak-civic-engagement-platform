# Security, privacy, retention and deletion

This software is not a security, legal or accessibility certification. Operators
must adopt effective policies, monitor their installation and maintain supported
dependencies. See [SECURITY](../SECURITY.md) for reporting.

## Access boundaries

Use TLS, synchronized clocks, a trusted reverse proxy and firewall restrictions.
Keep database and internal service ports private. Serve only the intended build
directory, never backup or private configuration directories. Restrict service
filesystem permissions and use a least-privilege database role.

Authorization checks current account status, database roles and purpose-specific
record access. Privileged operations require session-bound native MFA. Roles are
not a substitute for record scope. Public display names may be pseudonyms; login
identities, confidential evidence, contact rosters and finance are not public
profile fields. Expiring preview grants are read-only, bound account metadata,
not transferable credentials or alternate administration accounts.

## Operator facts and consent

Supply a legal publisher/operator, monitored contacts, applicable address when
required, reviewers and an adopted privacy/retention plan. Do not copy another
organization's policies, payee or factual claims. Email verification, newsletter
confirmation, member admission, public profile visibility and achievements
visibility are distinct permissions. A public achievement requires explicit
recorded opt-in; earning one is not consent.

Do not upload voter files, scrape applicant records, infer political beliefs,
profile sensitive attributes or turn uploaded evidence into targeting data.
Ordinary evidence intake remains locked. Do not promise it as a service.

## Retention plan

Adopt and disclose purposes, access, deadlines, deletion responsibility and backup/
provider-copy handling for at least:

- Account identity, authenticators, sessions and recovery records.
- Audit/security and administrator decisions.
- Consent, unsubscribe and suppression proofs.
- Published content, comments, revisions and referenced media.
- Private drafts, organizer rosters and confidential attachments.
- Any supported evidence sources and cleanup tombstones.
- Payments/status records and provider processing.
- Backups, logs and third-party copies.

No proposed period becomes a legal obligation merely because it appears in a
template. Backups can retain deleted records until adopted expiration/purge.
Document that limit; verify provider deletion rather than assuming it.

## Account and file deletion

The account workflow removes login access/sessions and anonymizes retained public
attribution where appropriate. Shared published contributions, moderation/security
evidence and required financial records can have different retention purposes.
Current content visibility still governs referenced files; historical references
do not make removed private media anonymously readable.

Unreferenced file deletion uses durable cleanup work. A failed physical deletion
must remain reviewable/retriable. Evidence expiry denies access even before storage
cleanup succeeds. Backup-copy deletion is a separate adopted operational process.
Test actual provider behavior before making deletion guarantees.

## External actions

Keep outbound, payment and advertising actions disabled until legal/operator
review, provider authorization, consent, secrets handling, suppression and live
exchange evidence are complete. A successful fixture, saved credential or share
click is not delivery, reach, provider approval or a financial transaction.

## Recovery and incident handling

Preserve protected backups, authentication encryption keys and known-good binaries.
Use an empty isolated restore target and quarantine external work. Revoke affected
sessions, review audit evidence and notify people according to your adopted plan.
Never post raw logs, headers, tokens, private evidence or recipient details in a
public issue. Record what was actually verified and what remains uncertain.
