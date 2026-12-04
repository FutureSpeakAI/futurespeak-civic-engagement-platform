# Portability and import/export

## Software independence

The reusable source can be operated indefinitely under AGPL-3.0-only, subject to
that license, available compatible infrastructure and your own maintenance.
No upstream uptime, updates, domain, hosted account or continued provider service
is guaranteed. Keep your own source archive, dependency notices, lockfile, backups
and operating instructions.

Core Node/PostgreSQL hosting and persistent local general media do not require a
Replit account. S3 general media and other providers are optional. This development
candidate adds separate encrypted local/S3 restricted-evidence storage; its full
membership, policy and recovery acceptance gates remain open. Configuring storage
does not enable active intake. See [storage](STORAGE.md).

## Four different exports

1. **Public source:** reusable application code, migrations, safe templates,
   documentation and dependency notices; no installed records or secrets.
2. **Member account export:** the authenticated person's own account/preferences/
   contributions/consent and related status information, not another person's
   private fields.
3. **Civic preparation export:** private draft or calendar content, not official
   submission, participation proof or a confirmed response.
4. **Operator recovery export:** sensitive database/files/runtime bundle used only
   for authorized backup and isolated restoration.

Never publish an operator bundle as a GitHub release asset.

## Corresponding source

`node scripts/package-source.mjs` prepares a source tarball for the installation's
source-download route. `SOURCE_ARCHIVE` selects a prepared archive; `SOURCE_URL`
should identify an actual corresponding repository/revision. Neither command
publishes a repository or deploys a website.

The application source route does not require an application account, but its
availability still depends on the host and platform access settings. Do not share
credentials to expose a private host. A development URL is not durable artifact
hosting. Verify an actual client download and its hash after configuring a host.

## Imports and reviewed civic information

No real civic roster, local calendar, election policy, contacts or organization
artwork is installed automatically. An operator reviews and maintains their own
sources. A source URL is not a working feed; record actual method/date, evidence
review separately, errors, conflicts, source versions and next maintenance action.
Do not infer events from recurrence or claim proceedings from a notice.

Use role-protected administration/editorial workflows for reviewed content and
source updates. Existing private installation provisioning hooks are optional
operator tooling, not preinstalled private content or public release data.

## Transfer/recovery

Use the operations CLI with an empty isolated PostgreSQL target, empty general
media/private storage and recovered encryption material. Verify hashes, record
relationships, visibility, content/history, roles, suppression/consent handling and
quarantined pending work. Evidence exports retain authenticated ciphertext and
require separate recovery keys. The current CLI quarantines all restored evidence
until current deletion-state reconciliation is implemented; it cannot certify
active evidence recovery from a snapshot or decision rows alone.

## Supported upgrade evidence

Distinguish actual earlier application execution from a populated prior-schema
fixture. This release's verification report must name the baseline and actual
result. The named earlier public baseline is v0.1.0 at
`e406e93fac25957d3a639e629265f1fe1508cc8b`. A fresh upgrade from that release to this
candidate remains a separate gate; do not substitute a synthetic prior schema or
publish private Git history to create an earlier baseline.
