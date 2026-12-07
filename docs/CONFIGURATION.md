# Configuration reference

Only variable **names** and placeholders belong in source. Configure values using
a protected environment file or secret manager. Do not commit `.env`, keys,
storage URLs containing capabilities, database dumps or deployment-specific grants.

| Names | Purpose and safe initial treatment |
|---|---|
| `DATABASE_URL` | Dedicated PostgreSQL URI; resolve credentials privately and URL-encode them |
| `BETTER_AUTH_SECRET` | High-entropy authentication/encryption secret; retain securely for restoration |
| `SESSION_SECRET` | Supported fallback used by verification tools; prefer the documented auth variable |
| `OWNER_SETUP_SECRET` | Different one-time bootstrap secret; remove after activation |
| `APP_URL`, `PORT`, `BASE_PATH` | Actual origin, required listening port, documented root base path |
| `APP_REVISION` | Exact deployed source identity: full Git commit SHA or `sha256:` followed by the source manifest tree digest; required for verified owner readiness and opening |
| `MEDIA_DIR` | Explicit persistent general-media directory |
| `PRIVATE_CONFIG_DIR`, `BACKUP_DIR` | Private persistent configuration and protected recovery bundles |
| `WORKER_IN_WEB` | Keep false with a separate worker; awake-process polling is not an always-on guarantee |
| `ALLOW_EXTERNAL_DELIVERY` | Keep false until explicit provider/consent review |
| `ALLOW_PAYMENTS`, `APPROVE_LIVE_PAYMENTS` | Keep false; legal payee and provider setup remain separate |
| `REQUIRE_EMAIL_VERIFICATION` | Email control policy; distinct from eligibility, approval and newsletter consent |
| `SOURCE_URL`, `SOURCE_ARCHIVE` | Actual corresponding source; do not advertise an intended/unverified URL |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE` | Optional **general media**, not eligibility storage |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Protected general-media credentials when that backend is used |
| `SMTP_URL`, `MAIL_FROM` | Optional transport and sender; acceptance is not delivery |
| `POSTMARK_WEBHOOK_SECRET` | Dedicated native Basic-auth callback secret |
| `MAIL_FEEDBACK_SECRET` | Different signed-relay authentication secret |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Optional processor/test credentials; never examples with real values |
| `SUPPORT_PAYEE`, `SUPPORT_WORDING` | Reviewed operator facts; an unset payee disables checkout |
| `GOOGLE_*`, `APPLE_*`, `MICROSOFT_*` | Optional OAuth setup; configure exact registered callback origins |
| `BLUESKY_*`, `MASTODON_*`, `FACEBOOK_*`, `INSTAGRAM_*`, `LINKEDIN_*`, `X_TOKEN` | Optional publishing adapters; no default account connection |
| `META_API_VERSION`, `LINKEDIN_API_VERSION` | Explicit supported adapter versions; consult integrations guide |

Do not configure private-staging target pins or grant values from another
installation. Installations using that optional guarded mode must establish their
own independent target metadata; never weaken those checks to reuse a private
installation.

## Deployed revision and owner readiness

Set `APP_REVISION` to the exact source you built. For a Git checkout, obtain the
full commit identity with `git rev-parse HEAD`. For a verified source archive
without Git metadata, use `sha256:` followed by `treeContentSha256` from its
`PUBLIC-SOURCE-MANIFEST.json`. Verify that manifest before using the digest.

Copy the resolved value into the protected environment; `.env` and service-manager
environment files do not execute `$(...)`. Give web and worker the same value and
restart matching services after a source update. Do not use a mutable label such
as `latest`, `development` or `unrecorded`. A revision value identifies source;
it is not proof that a test was performed.

The owner records performed checks and controls the earliest opening date through
the [readiness workflow](OWNER-READINESS.md). Nothing is automatically approved or
opened by configuration, installation, a passing public CI run or a calendar date.

## Optional eligibility policy

No jurisdiction, group, qualifying-event list or applicant evidence is installed
as an operator policy. Intake is locked. A trusted offline operator can configure a
policy **without unlocking intake** using:

```sh
pnpm --filter @workspace/api-server exec tsx ../../scripts/configure-eligibility-policy.mts /protected/policy.json
```

Example schema only, not an adopted policy:

```json
{
  "rules": {
    "schemaVersion": 2,
    "participationRequired": true,
    "residencyRequired": false,
    "groupLabel": "Fictional cooperative",
    "residencyJurisdiction": "Fictional borough",
    "participationInstructions": "Provide a minimal redacted record of your attendance at one configured orientation.",
    "residencyInstructions": "Residency evidence is not required by this demonstration policy.",
    "qualifyingEvents": [
      { "id": "orientation", "label": "Cooperative orientation", "cycle": "Demonstration cycle", "jurisdiction": "Fictional cooperative" }
    ],
    "effectiveFrom": null,
    "effectiveUntil": null,
    "renewAfterDays": 365
  },
  "reason": "Fictional demonstration configuration; not an admission decision"
}
```

Use your own legally and operationally reviewed policy, not this example.
Participation review requires at least one named qualifying event; **one** of the
listed events is sufficient. An event's optional `jurisdiction` restricts its
record issuer. Residency is an independent requirement with its own instructions.
Effective dates are explicit ISO timestamps with a timezone, or `null`. A renewal
period is 1–3660 days from the accepted review, or `null` for no periodic deadline.
Policy end dates and new policy versions can end eligibility sooner.

The owner can subsequently version policy through the UI. New versions invalidate
older eligibility immediately, even if the new policy starts in the future.
Legacy year/party policies remain readable with their original primary/runoff
and municipal-boundary meaning. New UI versions use the generic event schema.
See [membership policy semantics](MEMBERSHIP-POLICY.md) for compatibility,
admission checks and supported scope. This tool does not approve members, open
the community or enable evidence intake.
