# Development and reproducible checks

Use maintained Linux, the pinned Node/pnpm versions and the frozen lockfile.
Never inherit an installation database, environment, storage or provider secrets.
See [CONTRIBUTING](../CONTRIBUTING.md).

## Build and unit tests

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
BASE_PATH=/ pnpm --filter @workspace/futurespeak build
pnpm --filter @workspace/api-server build
pnpm --filter @workspace/api-server test
node scripts/source-manifest.mjs . --check
node --test scripts/check-source-manifest.test.mjs
node --test scripts/check-selfhost.test.mjs
```

Install/build operations can need package registries. They are not evidence of
offline operation or genuine provider exchange. Never expose Vite publicly.

## Non-destructive smoke

On Linux, start a separate closed fresh fixture yourself, obtain its Node server
PID, and use its literal loopback URL:

```sh
node scripts/check-selfhost.mjs http://127.0.0.1:3000/ SERVER_PID
```

This reads health/site/home only and verifies listener ownership. It cannot prove
user/admin workflows, database isolation, upgrade or restoration. It does not
create a cluster, activate an owner, log in, send mail or terminate processes.

## Release integration scope

Read [RELEASE-VERIFICATION](RELEASE-VERIFICATION.md) before integration work.
The earlier self-host provisioning, migration fault-injection and privileged
browser helper entry points are deliberately absent. Do not reconstruct them
from historical test results or describe those results as current execution.
Use a separately reviewed, isolated synthetic harness and report actual outcomes.
Do not sum overlapping check groups.

An actual earlier application binary is distinct from a populated prior schema.
Name the baseline. No previous public release is implied by a prior neutral
private artifact. Admission fixtures are not native eligibility review.
Owner actions do not prove ordinary-author authorization. Automated browser checks
do not establish spoken screen-reader accessibility.

## Source and dependency changes

Update contracts and generated clients together. Keep explicit forward migrations.
Regenerate third-party notices after frozen installation, review licenses and scan
the source and compiled output. Regenerate the source manifest after all edits:

```sh
node scripts/source-manifest.mjs .
node scripts/package-source.mjs
```

The exporter/packager also regenerate their own exported manifests. Check the
actual unpacked archive. Keep all installation configuration, credentials, logs,
test outputs, databases and history out of public source.
