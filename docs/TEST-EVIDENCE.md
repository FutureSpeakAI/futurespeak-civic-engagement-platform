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

## Verified remote CI revision and results

The implemented revision is
[`ffb55f339f0387c31a3a83b97399156bb8e8d764`](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/commit/ffb55f339f0387c31a3a83b97399156bb8e8d764),
tree `2f6000ea012e9f308013a9a4aa57aac5b2068a15`, submitted in
[pull request #2](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/pull/2).
[CI run 47377514006](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47377514006)
completed successfully. The checked-out pull-request merge revision was
`bb524d323e541370298e934a2ac31913e241a44e`; GitHub's Git tree API verified that
its tree is the same `2f6000ea012e9f308013a9a4aa57aac5b2068a15` as the implemented
revision. These results apply to that tree; later source changes require their
own verification.

The job steps and decoded logs were inspected, not inferred from the workflow
definition. The runner used Ubuntu 24.04, Node 24.22.3 and pnpm 10.26.1.

| Verified job | Observed result | Scope |
|---|---|---|
| [Source and unit checks, job 145196427119](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47377514006/job/145196427119) | PASS; 92/92 API test records and 4/4 script tests, no failures or skips | Frozen install, workspace typecheck, web/API builds and source-manifest checks also passed |
| [Isolated S3 protocol, job 145196427621](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47377514006/job/145196427621) | PASS; six actual SDK/HTTP subtests plus their parent, 7/7 records, no failures or skips; cleanup PASS | Pinned disposable RustFS container and owned synthetic bucket; genuine compatible-endpoint protocol behavior |
| [Isolated PostgreSQL, job 145196427727](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47377514006/job/145196427727) | Report status PASS; all 11 evidence groups passed, no failures or skips; verified shutdown | Fresh PostgreSQL 16 cluster in a new network namespace, normal migrations and real application-service lifecycle with seeded synthetic Actors |

The PostgreSQL report establishes trusted binary and namespace checks;
cluster/process/socket ownership and identity; normal auth and application
migrations run twice; real guard prerequisites; ownership, duplicate and missing
evidence handling; encrypted local upload, sealing and submission; seeded-Actor
role/MFA/self-review/revision checks, review and deletion; policy supersession and
withdrawal; audit behavior, inactive-owner and closed-installation checks; absence
of native sessions and external jobs; and verified shutdown. Seeded Actor fields
exercise the guards but do not establish native login, a session MFA ceremony,
browser end-to-end behavior, populated restoration or production deployment.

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
| Workspace typecheck / web and API builds | Baseline and development candidate passed locally; verified remote run and tested tree recorded above |
| Existing API contracts | 7 policy/closed-intake/external-effect/native-import tests |
| Ciphertext adapters | 12 tests, including real filesystem persistence and three competing Node writer processes; S3 transport injected |
| Vault and keys | 40 adversarial tests across real local storage and injected S3 transport |
| Application facade | 13 substantive checks plus parent; real local storage with all native-import, network and DB-access counters at zero |
| Recovery inventory | 15 pure manifest/checksum/reference/quarantine tests; no PostgreSQL restore |
| HTTP router | 32 actual loopback HTTP cases in one isolated harness; DB/identity/storage collaborators mocked |
| Request-path logging | 3 regressions for mixed-case capability/evidence paths and query removal |
| Source checks | Two manifest tests and two read-only checker tests |
| Real S3 protocol | Remote CI: six real SDK/HTTP subtests plus parent against disposable RustFS; cleanup passed |
| Real PostgreSQL service lifecycle | Remote CI: all 11 evidence groups passed using an owned PostgreSQL 16 cluster and seeded synthetic Actors; shutdown verified |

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

The verified compatible-endpoint and PostgreSQL fixtures do not establish a
production S3 provider's configuration or durability, native authentication
exchanges, assigned-case authorization, a complete browser membership lifecycle,
populated database restoration, migration fault tolerance, Compose application
runtime, live external providers, owner/legal acceptance, or spoken accessibility.

The local runner has no PostgreSQL or Docker/Podman binaries. A newly owned Unix
socket and `unshare --net` both fail with `EPERM`. Local PostgreSQL and S3 service
integration therefore remain **NOT RUN**. No installed database was used as a
substitute and no isolation restriction was weakened. The successful remote
fixtures above ran separately on a capable CI runner.

CI source is versioned in `.github/workflows/ci.yml`. The actual successful run is
linked above and on the development pull request. Passing these scoped checks
does not pass any full acceptance gate in [release status](RELEASE-STATUS.md).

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
before service access. Both remote runners subsequently passed in the verified
CI run above; those outcomes do not change the local **NOT RUN** record.
