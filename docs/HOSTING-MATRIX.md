# Hosting selection and operator deployment checklist

The application is not tied to a hosting vendor. Its core requires Node.js 24,
PostgreSQL 16+, persistent writable storage, a public HTTP origin for remote
use, and a durable worker. The reference validation targets are Linux and
Docker Compose; other hosts are compatibility candidates, not certified targets.

| Environment | Recommended arrangement | Verification boundary |
|---|---|---|
| Personal computer / local VM | Compose, loopback binding, synthetic accounts | Local evaluation, not public production |
| Linux VPS / bare metal / homelab | Compose or separately supervised Node web + worker, dedicated PostgreSQL, TLS proxy | Reference Linux and Compose paths; host security is operator responsibility |
| Managed PostgreSQL + Linux compute | Native services with privately resolved DB URI and durable storage | Validate TLS, migration permissions, connection limits and backup/restore on actual service |
| Managed container hosting | Same application image, independent migration job, persistent DB/media/config, always-on worker | Validate volumes, routing, process lifecycle and network policy; no provider-specific guarantee |
| Kubernetes or other orchestrators | Separate web/worker workloads and one controlled migration job, external DB and supported persistent media/config | Architecture candidate; manifests, scaling and recovery are not certified |
| Request-only functions / static website hosting | Not supported as a complete installation | Durable jobs, sessions, database writes and persistent storage are required |
| Windows/macOS | Linux VM or compatible container engine | Native execution and CPU-specific image support require separate tests |

## Deployment contract

- Build one exact source revision. Keep the web and worker on the same revision,
  runtime configuration, database and storage. Never run demo fixtures in production.
- Run migrations once before starting the matching web and worker. Do not assume
  a backwards-compatible schema or automatic rollback.
- Use a dedicated unprivileged service identity and database role. Keep the DB,
  private configuration, backups and media credentials off public networks.
- Expose the web service at the root of a real HTTPS origin through a controlled
  proxy. Restrict forwarded headers to trusted proxies; verify cookies, origin
  checks, redirects and actual authentication with your own infrastructure.
- Persist all required volumes. Ephemeral filesystem storage is unsuitable for
  local media, private configuration or backup custody.
- Keep a durable worker running even when no browser is connected. Do not assume
  autoscaling web processes or request-only functions perform scheduled work.
- Keep external providers and payments disabled until separately verified. Real
  restricted-evidence intake remains locked; storage configuration cannot open it.
- Record the precise release, deployed image digest if applicable, configuration
  version, backup/recovery receipt and responsible operator without exposing secrets.

## First installation with Compose

On a clean verified checkout, follow [Quickstart](QUICKSTART.md). The optional
environment initializer generates independent random keys in a protected .env
and refuses to overwrite an existing environment. It does not provision accounts,
start services, access a database or choose any membership policy.

Before starting services, inspect local configuration privately. On a public
host, set your actual HTTPS origin, establish DNS/TLS, and review the proxy.
Use the default local database container only when appropriate; external managed
PostgreSQL requires its own provisioning and service arrangement. Never put
private database credentials in source or ticket screenshots.

## Installation acceptance and migration between hosts

1. Verify the exact source and build; review [release status](RELEASE-STATUS.md).
2. Confirm blank installation is closed, setup is inactive until configured,
   and no default accounts or provider credentials are present.
3. Activate a single owner using the documented one-time secret and MFA. Retire
   that secret after activation without rotating retained encryption keys.
4. Establish backup custody and an isolated restore rehearsal before admitting
   users. Verify database relationships, media, private config and keys.
5. Check [owner readiness](OWNER-READINESS.md), authorization and accessibility
   at the actual host. Configure identity, branding, policies and consent locally.
6. To migrate, keep the source and destination separate; perform the documented
   recovery procedure into an empty isolated destination, retain old infrastructure,
   verify behavior and only then switch traffic. Do not use a source export as a
   backup or treat a code rollback as a database restore.

See [Installation](INSTALLATION.md), [Operations](OPERATIONS.md),
[Storage](STORAGE.md), [Security and privacy](SECURITY-PRIVACY.md),
[Portability](PORTABILITY.md) and [Installation recovery](INSTALLATION-RECOVERY.md).
