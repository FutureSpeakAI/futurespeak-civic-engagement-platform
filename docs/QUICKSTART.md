# Quickstart

Use an isolated Linux machine or VM first. Do not point fixture tools at an
existing installation. The source archive is software, not a copy of any
organization's accounts, content or policies.

This is a developer preview. Use synthetic content and accounts for evaluation;
see [release status](RELEASE-STATUS.md) for features that remain gated.

## Prerequisites

- Node.js 24 and pnpm 10.26.1.
- PostgreSQL 16 or newer, including `initdb`, `postgres`, `pg_dump` and `pg_restore`
  for the supported isolated verification/recovery tools.
- Persistent writable media/private-config/backup directories.
- A supported browser for browser checks; install Playwright's Chromium through
  the documented developer setup if no compatible executable is installed.
- For public service: a controlled domain, HTTPS reverse proxy, monitored contacts
  and an operator-reviewed security/privacy/retention plan.

## Fast path: new Compose installation

Use a fresh, verified checkout and Node.js 24 with Docker Compose installed.
This helper is deliberately for a new Compose environment, not upgrades. It
never connects to a database, installs packages, starts services or prints secrets.

```sh
node scripts/init-installation.mjs
docker compose config --quiet
docker compose up --build -d
```

For a public installation, pass your actual HTTPS origin to the initializer
with `--origin` and follow the [hosting matrix](HOSTING-MATRIX.md) and
[installation guide](INSTALLATION.md) before exposing traffic. The default
origin is local evaluation only. The generated .env uses independent random
database, authentication and one-time setup secrets, a verified source digest,
disabled external delivery and payments, and no provider credentials. It is
created exclusively with restrictive permissions and cannot replace an existing
.env. Read the one-time setup value only in your local protected environment;
never share the file. The manifest check runs before generating .env because
environment files are intentionally not public source. Do not weaken the
manifest verifier to include secrets; verify clean source separately.

Open http://localhost:3000 for the default local installation. Complete the
owner MFA/setup steps below and retire the one-time setup value. For a public
deployment, retain the installed authentication key securely for recovery.
The blank site is named **Community**, with no configured organization logo, contacts or adopted membership policy. Choose the organization identity in owner Settings after setup. Software authorship and AGPL notices remain in the source distribution, not as mandatory installation branding.
No community opens automatically.

## Install with Node

1. Unpack the release into a dedicated checkout and create a dedicated database.
2. Copy `.env.example` to a protected environment file outside source control.
   Replace placeholders. A service manager does not necessarily expand shell or
   Compose expressions; use a complete, privately resolved database URI.
3. Supply a unique authentication secret and different one-time owner secret,
   actual `APP_URL`, `PORT=3000`, and persistent media/config/backup paths.
4. Install and build:

```sh
pnpm install --frozen-lockfile
pnpm run typecheck:libs
pnpm --filter @workspace/futurespeak build
pnpm --filter @workspace/api-server build
pnpm --filter @workspace/api-server migrate
node scripts/generate-notices.mjs
node scripts/package-source.mjs
```

5. Load the protected configuration through your service manager, then run:

```sh
NODE_ENV=production pnpm --filter @workspace/api-server start
pnpm --filter @workspace/api-server worker
```

These are **two separately supervised services**, not two sequential commands
in one blocking shell. Preserve their logs privately. See [installation](INSTALLATION.md)
for a long-running service configuration.

6. Visit `/account/register`. Sign in, open `/account/security`, enroll and verify
   an authenticator, and save backup codes privately. Open `/setup` and provide the
   one-time setup value. Remove that setup value from the service environment
   after successful activation and restart services.
7. Ownership does not establish reviewed legal policies, provider configuration
   or an open community. Complete [owner review](ADMIN-GUIDE.md) before any opening.
   For membership that needs no source documents, deliberately configure both
   evidence requirements off and follow the
   [ordinary membership procedure](MEMBERSHIP-POLICY.md#ordinary-membership-without-source-documents).
   Verified identity, assigned human review and separate approval remain required.

No default accounts or automatic civic imports exist. Optional `seed` creates
explicitly labeled generic examples; it does not bypass closure.

## Container option

The separate **Isolated Compose runtime** workflow exercises the image,
migrations, closed startup, registration, worker processing, persistence across
restart and populated database recovery. Verify that workflow on the commit you
are installing. It does not test your host's DNS, TLS, backup custody or providers.

Source includes `Dockerfile` and `compose.yaml`:

```sh
docker compose config --quiet
docker compose up --build -d
```

Supply your own protected `.env` first. Containers persist database, media and
private configuration through named volumes. Runtime validation status must be
read from the release report; configuration presence is not execution evidence.

## Deliberate limits

External delivery/payments are disabled by default. Independent encrypted local
and S3 evidence adapters and synthetic HTTP review workflows are implemented.
Ordinary membership-evidence intake is locked, including with native storage
configured. Automated checks are not legal, accessibility, security or uptime
certification. See [release status](RELEASE-STATUS.md) for the complete boundary.
