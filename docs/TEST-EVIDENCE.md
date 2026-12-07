# Reproducible test evidence

This file describes verification that can be reproduced on the corresponding
source. It is not a security certificate, live-provider acceptance or permission
to enable restricted-evidence intake.

## Candidate identity

Use the Git commit SHA associated with a workflow run, plus the deterministic
`PUBLIC-SOURCE-MANIFEST.json` tree digest. Verify source before building:

```sh
node scripts/source-manifest.mjs . --check
node scripts/verify-public-delta.mjs .
node --test scripts/check-source-manifest.test.mjs
pnpm install --frozen-lockfile
pnpm --filter @workspace/api-server test
pnpm run build
```

Use Node.js 24 and pnpm 10.26.1. The package-manager version is pinned in the root
package manifest. A different package-manager major is not the reference frozen
installation procedure.

## Automated scopes

| Workflow | What it executes | What it does not establish |
|---|---|---|
| Safe source verification | Exact source manifest, read-only smoke-checker tests, API unit tests, workspace typecheck/build | Live operation or provider exchange |
| Distribution verification | Source/privacy-pattern check, reproducible archive, dependency notices/SBOM consistency, registry advisory report | Exhaustive source audit or absence of unknown vulnerabilities |
| Isolated storage conformance | Synthetic local/S3 storage and database contracts inside disposable isolation | A specific operator's production storage configuration |
| Independent runtime and upgrade | Native Linux/PostgreSQL runtime, actual v0.1.0 baseline upgrade, ordinary document-free membership without fixture intake flags, source serving, browser checks and populated recovery | Live identity delivery, destructive migration-interruption testing or manual screen-reader acceptance |
| Isolated Compose runtime | Container build, non-root permissions, explicit migration, closed startup, registration, worker processing, restart and populated recovery | Host TLS/DNS or production availability |
| Portable membership lifecycle | Local/S3 HTTP evidence review, named-event policies, invalidation, recovery, notification guards, distinct staff workflows and stopped-services local pg_dump capture/verification | Authorization to collect real records; exhaustive operational coverage |

Integration fixtures use fictional identities and content, empty disposable
databases and isolated network/storage resources. Their privileged setup helpers
must never target an installed service. Application authorization failures remain
failures to diagnose; tests must not weaken production permissions to pass.

## Recorded recovery checkpoint

The December 7 continuation recovered source commit
`42b639e2643619f25d77d0ae6a02fe8ce7dab89c`. Five workflows passed on that commit;
Portable membership lifecycle failed because its fixture attempted ordinary
membership approval on a reused administrator account. The application correctly
refused. Commit `7066119ea8a4dbaba81b5e7d2030fe8cfbc54271` preserves that negative
check and returns the synthetic actor to member through the real owner role API
before ordinary approval. Fresh results for that commit and subsequent candidates
are available in [Actions](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions).

The preceding candidate's all-green result does not replace the failure above.
Uncommitted work recovered from an interrupted session is not verified merely
because it exists; its unit, build and applicable integration checks must run
on the candidate that includes it.

## Local execution limits

Some managed development environments cannot create the isolated network
namespaces, PostgreSQL processes, container stacks or socket-owner observations
required by the integration harness. Record those checks as not run locally and
use the exact-candidate GitHub runner results. Never remove an isolation check or
point a fixture at a live database to work around the local environment.
