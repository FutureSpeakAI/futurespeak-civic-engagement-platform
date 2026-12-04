# Installation and deployment

## Supported non-container layout

Use Linux, Node 24, pnpm 10.26.1 and PostgreSQL 16+. The production API serves the
built website, so only one HTTP upstream is required. Development Vite is not a
public production server. Build dependencies at installation time, never at
ordinary service startup.

Create a non-root service account, dedicated database/role and application-owned
persistent directories. Keep private configuration and backups outside the public
web root. Install PostgreSQL client tools for backup/restore. Protect authentication
secrets separately; a source archive is not secret recovery.

Follow [quickstart](QUICKSTART.md) for exact build/migration commands. The
application binds its configured `PORT`; restrict direct network access regardless
of which host interfaces the process binds.

## Protected environment

The operator supplies a resolved database URI and high-entropy authentication
secret. Never paste values into issue reports. `.env.example` contains names and
placeholders only; it is not an operational environment.

Set `APP_URL` to the actual externally visible origin. Set `BASE_PATH=/` for the
documented single-origin installation. Keep web and worker on the same release,
database, media and private-configuration paths. Do not configure a private
installation's preview grant, identities or content packet.

## Reverse proxy and TLS

Example Caddy routing for a reserved fictional hostname:

```caddyfile
publication.example.invalid {
    reverse_proxy 127.0.0.1:3000
}
```

Replace the hostname with one you control. This example does not buy a domain or
configure DNS. Forward the original host/protocol from the single trusted proxy,
firewall the backend port and keep PostgreSQL off the public network. Test secure
cookies and authentication origins on the actual host before admitting users.

## Supervised long-running services

Example systemd web unit fragments; replace installation paths and account names:

```ini
[Service]
User=futurespeak
WorkingDirectory=/opt/futurespeak
EnvironmentFile=/etc/futurespeak/runtime.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node --enable-source-maps artifacts/api-server/dist/index.mjs
Restart=on-failure
UMask=0077
```

The separate worker uses the same protected environment, with the API directory
as its working directory so its installed `tsx` loader resolves:

```ini
WorkingDirectory=/opt/futurespeak/artifacts/api-server
ExecStart=/usr/bin/node --import tsx src/platform/worker.ts
```

Choose your actual Node binary; do not assume `/usr/bin/node` exists on every
distribution. Keep installed dependencies readable to the service account.
Run migrations explicitly before starting matching web/worker binaries.
`WORKER_IN_WEB=false` avoids duplicate arrangements when the worker is separate.
Configure startup ordering and an appropriate service dependency on PostgreSQL.

## Docker Compose

This recipe is experimental/unverified for the final release. Its final build
attempt completed application build steps but failed during image export because
of the build environment's storage quota; final container startup, migration,
worker and backup checks were consequently not run. Use the verified non-container
installation above, or validate the recipe independently before relying on it.

Compose defines PostgreSQL, a one-shot migrator, web and worker. Web is bound to
loopback for a host reverse proxy. Database/media/backup/private-config volumes
must remain persistent. The migration/worker container commands run installed
Node/tsx directly rather than installing packages at startup.

The image is intended for a non-root runtime. Container engine, registry access,
CPU/libc support and actual Compose execution are separate verification facts.
Consult the release evidence; do not infer a successful container run from the
YAML or a successful same-user Node run.

## First-owner bootstrap

First registration grants only member status. Verify an authenticator before
using `/setup`. The one-time owner secret must differ from the authentication
encryption secret. After activation, remove only the setup value from that
installation's protected configuration and restart it. Do not rotate the
authentication secret as a substitute: it protects retained encrypted material.

Never run fixture role-granting or database-reset tools on an installed service.
Owner activation, community opening, evidence intake and external providers are
separate gates; none follows automatically from an installation.
