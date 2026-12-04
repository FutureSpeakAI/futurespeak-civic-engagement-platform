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

## Optional eligibility policy

No municipality, party, election-year list or applicant evidence is installed as
an operator policy. Intake is locked. A trusted offline operator can configure a
policy **without unlocking intake** using:

```sh
pnpm --filter @workspace/api-server exec tsx ../../scripts/configure-eligibility-policy.mts /protected/policy.json
```

Example schema only, not an adopted policy:

```json
{
  "rules": {
    "years": [],
    "participationRequired": false,
    "residencyRequired": false,
    "municipality": "Fictional borough",
    "party": "Fictional association"
  },
  "reason": "Fictional demonstration configuration; not an admission decision"
}
```

Use your own legally and operationally reviewed policy, not this example. A
participation requirement needs at least one qualifying configured year. The
existing participation model uses primary/runoff event types; this is not a
general-purpose legal eligibility engine. The owner can subsequently version
policy through the UI. New versions invalidate older eligibility decisions.
This tool does not approve members, open the community or enable evidence intake.
