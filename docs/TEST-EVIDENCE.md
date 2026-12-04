# Independent evidence milestone: test evidence

## Baseline and environment

Public baseline: `e406e93fac25957d3a639e629265f1fe1508cc8b`, tree
`1c6c3b2cf0b6eda1e3f64153a3e1d2078b49a96f`; 2,169 tracked files.
Baseline manifest content digest:
`f55ce48c7cbf36601bb0c0ee70506ad921fd58fd2102ec883c679147d67c0d93`.
Lockfile SHA-256 (unchanged):
`80b63119c2eef3eeacb1e381f770d4335210aa741f1ddc40e4fb8aabc24b85ca`.

Executed December 4, 2026 in a fresh public-only checkout on Linux, Node
24.22.3, pnpm 10.26.1 through Corepack. No private installation database,
credentials, artwork, records, grant or Git history was imported.

## Executed commands

From repository root unless a working directory is specified:

```sh
corepack pnpm@10.26.1 install --frozen-lockfile
corepack pnpm@10.26.1 run typecheck
BASE_PATH=/ corepack pnpm@10.26.1 --filter @workspace/futurespeak build
corepack pnpm@10.26.1 --filter @workspace/api-server build
node scripts/source-manifest.mjs . --check
node --test scripts/check-source-manifest.test.mjs scripts/check-selfhost.test.mjs
git diff --check
```

From `artifacts/api-server`:

```sh
node --import tsx --test tests/*.test.ts
```

The Node loader invocation runs the same tests without the `tsx` command's
unnecessary IPC listener. The local environment rejects that IPC socket with
`EPERM`; this is recorded rather than relabeled a test pass.

## Scope of current checks

| Check | Evidence scope |
|---|---|
| Frozen dependency installation | 600 packages installed; lockfile unchanged |
| Workspace typecheck / web and API builds | Baseline and development candidate passed; exact pushed revision and CI run are recorded on the pull request |
| Existing API contracts | 7 policy/closed-intake/external-effect/native-import tests |
| Ciphertext adapters | 12 tests, including real filesystem persistence and three competing Node writer processes; S3 transport injected |
| Vault and keys | 40 adversarial tests across real local storage and injected S3 transport |
| Application facade | 13 substantive checks plus parent; real local storage with all native-import, network and DB-access counters at zero |
| Recovery inventory | 15 pure manifest/checksum/reference/quarantine tests; no PostgreSQL restore |
| HTTP router | 32 actual loopback HTTP cases in one isolated harness; DB/identity/storage collaborators mocked |
| Request-path logging | 3 regressions for mixed-case capability/evidence paths and query removal |
| Source checks | Two manifest tests and two read-only checker tests |

The final ordinary API wildcard run passed 92/92 Node test records, with zero
failures, skips or cancellations. That total includes parent tests and the HTTP
harness wrapper; its 32 nested HTTP cases are reported separately.

Do not add overlapping scopes into a whole-product certification. The HTTP
harness checks the real intake lock and handler sequencing, but positive cases
explicitly mock collaborators. Synthetic actors do not prove native login/MFA.
The storage tests model a failed database commit by retrying after incoming bytes
are removed; that is not database fault injection.

## Reproduced failures and fixes

- The v0.1.0 loopback checker called `networkInterfaces()` even for an owned
  literal-loopback socket; the local runtime denies that query. The fix preserves
  UID/PID/socket checks and inspects interfaces only for wildcard listeners.
  Its regression forces that query to fail and verifies the loopback path.
- Review identified blocking FIFO keyring reads, expiry checks before lengthy
  I/O, a seal/upload race and unsafe writable ancestors. Focused regressions now
  cover nonblocking bounded key loading, late expiry, immutable sealing and
  directory safety, dot-prefixed path boundaries, expiry during the final storage
  operation and preserving immutable bytes through a transient tombstone-check outage.
- Mixed-case request paths could bypass capability redaction; logging now matches
  the case-insensitive routing behavior.
- Evidence GET previously sent plaintext before transaction commit. Mocked audit
  and commit failures now demonstrate that no plaintext is sent on either failure.

## Not established by these checks

Current synthetic storage tests do not establish live S3 provider behavior,
native authentication exchanges, assigned-case authorization, full database
membership lifecycle, populated database restoration, migration fault tolerance,
Compose runtime, live external providers, legal adoption, or spoken accessibility.

The local runner has no PostgreSQL or Docker/Podman binaries. A newly owned Unix
socket and `unshare --net` both fail with `EPERM`. No installed database was used
as a substitute and no isolation restriction was weakened. Opt-in integrations
on another runner must record their actual executed result separately.

CI source is versioned in `.github/workflows/ci.yml`. A workflow file alone is
not a successful CI run. Final revision, remote result and any additional scoped
integration evidence must be attached to the development pull request.

## Opt-in integration runners

The separate database CI job creates a new PostgreSQL 16 cluster inside a fresh
OS network namespace and runs as the unprivileged runner UID. It checks process,
path, socket, directory ownership and database identity before normal migrations.
It never accepts an installed database target, runs reset/fault-injection helpers,
or recursively removes database directories. Normal migrations run twice; the
subsequent service lifecycle uses explicitly seeded synthetic Actors. No native
authentication or session-MFA claim follows from those Actors.

The separate S3 protocol job creates a disposable vendor container, fresh
credentials, a loopback-only port and new bucket. Six protocol subtests use the
real SDK and HTTP service for conditional creation, encrypted lifecycle, integrity,
namespace/key recovery, deletion and expiry/inventory. Cleanup is constrained to
the verified job container and created synthetic objects. This is a contract
fixture, not endorsement or production certification of a provider.

Both runners are excluded from the ordinary unit-test wildcard. The local
database preflight stopped before creating any cluster because the required
binaries were absent. The local S3 runner refused missing fixture confirmation
before service access. Their remote outcomes must be read from the actual CI run.
