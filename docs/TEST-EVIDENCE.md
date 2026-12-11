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

## Verified December 7 preview checkpoint

Commit `ecfc288d66e6f71ad1e662a889b54f6e33318b37` passed all six workflows:

| Workflow | Exact run |
|---|---|
| Safe source verification | [47853509837](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47853509837) |
| Distribution verification | [47853509730](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47853509730) |
| Isolated storage conformance | [47853509818](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47853509818) |
| Independent runtime and upgrade | [47853509751](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47853509751) |
| Isolated Compose runtime | [47853509746](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47853509746) |
| Portable membership lifecycle | [47853509784](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47853509784) |

The underlying logs include a genuine production-mode document-free membership
journey without synthetic intake flags, both local/S3 distinct-role journeys,
and the built offline capture/verifier with actual `pg_dump`, encrypted-object
parity, no-overwrite and damaged-file refusal. Native populated upgrade/restore
and the independent Compose scenario passed. Local validation on the same
application snapshot passed all 74 API tests and the full workspace build.

The subsequent owner-readiness recording and opening-schedule changes require
their own exact-candidate runs. The checkpoint above is retained as historical
evidence and is not silently assigned to later source.

## Merged-main checkpoint verified December 8, 2026

Merged commit `7724d8e2f30529de00e7f6e2dbc8164d4b5085ee` includes the subsequent
owner-readiness recording and opening-schedule changes. All six **push** workflows
completed successfully on this exact merged commit:

| Workflow | Exact merged-commit run |
|---|---|
| Safe source verification | [47858922165](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47858922165) |
| Distribution verification | [47858922119](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47858922119) |
| Isolated storage conformance | [47858922360](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47858922360) |
| Independent runtime and upgrade | [47858922088](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47858922088) |
| Isolated Compose runtime | [47858922029](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47858922029) |
| Portable membership lifecycle | [47858922092](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/47858922092) |

These are results for the merged source, separate from the earlier PR-candidate
checkpoint above. They establish the automated scopes described in this document;
they do not establish complete restricted-evidence restoration, independent
checkpoint/key custody, human screen-reader acceptance, live provider exchanges,
or a particular installation's production readiness. The distribution remains a
developer preview, and ordinary restricted-evidence intake remains locked.

## Verified December 11, 2026 portable preview

PR [#6](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/pull/6) was
merged as `7f66d098c97402148e1ed2330c9f380419e4c8cc`. The tested candidate
`ce3338e194c2578a7d40cd2743a7f378bcf8c29f` and the merge have zero file differences.
All seven PR workflows passed, including both membership jobs and every listed step.

| Workflow | Exact candidate run |
|---|---|
| Safe source verification | [48796388771](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/48796388771) |
| Distribution verification | [48796388810](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/48796388810) |
| Independent runtime and upgrade | [48796388692](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/48796388692) |
| Isolated Compose runtime | [48796388687](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/48796388687) |
| Isolated storage conformance | [48796388664](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/48796388664) |
| Focused operational recovery | [48796388909](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/48796388909) |
| Portable membership lifecycle | [48796388696](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions/runs/48796388696) |

The candidate's distribution log reports 2,261 files including the manifest, zero
matches in the defined credential/installation-identity screen and zero known
dependency advisories at verification time. The independently rebuilt container
reported the identical archive digest. The new guarded first-run initializer was
used in the actual Compose startup, migration, non-root runtime, synthetic
registration, worker, restart and populated recovery scenario.

- Source-tree SHA-256: `eb00c1481701b30996a950af4618d538d4a5c547ef2f5d53173cd4f9c6cfe3f0`
- Deterministic source-archive SHA-256: `0fb3a864bfc2b4abe4e3845476e3c4bcdd8213f3905c2834d08401e2920bcdb5`
- Archive size: 1,365,041 bytes.

These hashes describe that checkpoint, not future documentation revisions or
GitHub's separately generated archive format. The screen is not an exhaustive
secret audit; actual provider authorization, operator security and manual
accessibility remain unverified. Restricted-evidence intake remains locked.

## Local execution limits

Some managed development environments cannot create the isolated network
namespaces, PostgreSQL processes, container stacks or socket-owner observations
required by the integration harness. Record those checks as not run locally and
use the exact-candidate GitHub runner results. Never remove an isolation check or
point a fixture at a live database to work around the local environment.
