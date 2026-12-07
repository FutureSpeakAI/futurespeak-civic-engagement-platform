# Verification scope of this source release

This candidate replaces the earlier private neutral export's provisioning
helpers. It does not re-upload those helpers under another name or encoding.
The removed tools combined database lifecycle operations, process termination,
synthetic privileged setup and migration fault injection. They are not runtime
dependencies. Their historical results are not fresh results for this release.

## Shipped safe checks

- API unit tests use fictional data without a running installation.
- `node --test scripts/check-source-manifest.test.mjs` checks the complete
  regenerated, deterministic inventory.
- `node scripts/source-manifest.mjs . --check` verifies exact source bytes.
- `node scripts/check-selfhost.mjs http://127.0.0.1:PORT/ PID` performs three
  read-only GET requests against an inactive-owner, closed fresh fixture.
  Linux process UID, socket inode ownership and loopback binding (or a namespace
  with only internal loopback addresses and no IPv4 routes) are checked.
  It accepts no credentials, redirects, database URI, provider configuration or
  mutation commands. It is not a user/admin journey or recovery test.

Do not invoke fixture testing from a live installation. A read-only smoke check
is not proof of process isolation, rollback, accessibility or provider delivery.

## Separate integration verification

Release maintainers may use a separate, reviewed integration harness on an
unpacked candidate. Use an OS network namespace with only loopback available,
a new owner-only PostgreSQL Unix-socket directory with TCP disabled, a new
cluster and empty databases, minimal generated configuration and no inherited
provider credentials. Confirm namespace, process, socket and filesystem ownership
before requests, migrations, restore or graceful process shutdown. Never pass
credentials through command-line arguments or target an existing installation.

Integration results must identify the exact unpacked archive, source and build
hashes, synthetic preconditions, actual baseline and individual outcomes.
Distinct-role behavior is separate from owner-only behavior. SQL admission
fixtures are not native evidence review. General media restore is not independent
restricted-evidence restore. No previous public version is implied.

Destructive migration interruption/backend termination testing is **not shipped**
in this release. Do not claim such a test passed because an older private
candidate had a passing result. Normal restart/retry and repeated migration are
different scopes. If an isolated check cannot run, record it as not run.

## Packaging and source integrity

`node scripts/source-manifest.mjs .` regenerates the manifest from allowed files.
The manifest excludes itself to avoid a circular digest. Its complete file
inventory and category hashes contain no generation timestamp or machine paths.
The corresponding-source exporter regenerates after identity/dependency changes;
the packager regenerates again after lockfile processing, then archives only the
listed files plus the manifest. Never copy an older manifest as the new seal.

Validate the unpacked archive, not just its preparation directory. Keep generated
logs, backups, credentials, browser state, databases and compiled artifacts out of
public source. A source hash proves identity, not execution.

## Explicit limits

The separate CI workflows exercise native Linux, Compose, local/S3 evidence,
distribution integrity, and synthetic membership/recovery scenarios. A passing
run applies only to its recorded candidate commit; use the current pull request's
run links to verify the result. Live email/social/payment exchanges, legally
effective operator policies and spoken assistive-technology assessment still
require separate evidence. Portable restricted-evidence primitives and fixtures
are present, but ordinary-runtime intake remains locked pending complete
operational recovery, independent checkpoint custody and acceptance.
