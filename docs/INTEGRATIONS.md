# Optional integrations

All adapters default unconfigured; real external delivery/payments remain disabled
until an operator explicitly configures and verifies them. No saved token,
successful fixture or preview proves a genuine provider exchange. Providers can
change APIs, pricing, permissions or availability independently of this license.

| Capability | Implemented contract and limitation |
|---|---|
| Native accounts | Application-owned Better Auth/PostgreSQL; no paid identity host required |
| Google, Apple, Microsoft | Separate optional OAuth configurations and `/api/auth/callback/{provider}` origins |
| Email | Nodemailer/SMTP; sender authentication and deliverability are operator responsibilities |
| Stripe | Optional support/checkout and signed `/api/stripe/webhook`; reviewed payee required |
| General media | Persistent filesystem or S3-compatible adapter |
| Restricted evidence | Separate encrypted local-filesystem or S3-compatible adapters, with legacy native-storage compatibility; ordinary intake remains locked |
| Bluesky | Authorized account PDS/DID/token, not a public read-only AppView |
| Mastodon | Operator's HTTPS instance and write authorization; provider idempotency |
| Facebook Pages | Page ID/token and publishing permission; not personal-profile auto-posting |
| Instagram | Professional account, single-image native alt text, pinned contract below |
| LinkedIn | Authorized author identity and explicit supported API version |
| X | Authorized publishing token and provider-specific access requirements |

## Compatibility identifiers

The Stripe metadata application identifier is a stable internal protocol constant, not an installation name or publisher identity. Preserve it across upgrades and rollbacks so existing verified processor events remain reconcilable. Calendar event UID namespaces and webhook usernames are likewise stable protocol identifiers. These public constants are not secrets. Actual provider accounts, credentials, payee names, and operator branding are installation configuration.

## Native Postmark feedback

`POST /api/mail/feedback/postmark` uses dedicated **HTTP Basic** authentication
configured with username `futurespeak` and password `POSTMARK_WEBHOOK_SECRET`.
The username is a public protocol constant, not a supplied account credential.
It does not require a user's login and
does not use native HMAC. Never put callback credentials in documentation or a
public URL.

SMTP includes `X-PM-Metadata-fsDeliveryId`; native `Metadata.fsDeliveryId`, recipient
and provider message identities must correlate. `Bounce` and `SpamComplaint` are
distinct envelopes. Event type/ID deduplication allows a later complaint after a
bounce; an identical repeat acknowledges without a second effect, and changed
contents under a reused identity are rejected.

Complaint/permanent suppression cannot be undone by an older temporary event.
Temporary problems defer. Current consent, unsubscribe and suppression are
rechecked at actual queued/retry dispatch. Feedback/event/suppression changes are
transactional. Persistence failure returns a retriable failure, not false success.
Authenticated uncorrelated verification/sample events acknowledge safely without
creating or suppressing recipients.

Postmark expects 200 for verification. Its documented retries include 5xx, 408,
429 and network errors; other 4xx are dropped. SMTP acceptance is not inbox
delivery. Operators must verify their actual server, HTTPS callback, metadata,
feedback and suppression before enabling real mail.

## Separate authenticated relay

`POST /api/mail/feedback` implements a timestamped HMAC-SHA256 envelope contract
with its own `MAIL_FEEDBACK_SECRET`. It is not Postmark-native feedback and must
not substitute for native provider evidence. A relay operator must implement and
verify that contract rather than forwarding unauthenticated provider JSON.

## Instagram

The implemented single-image path is **Meta Graph API v27.0 with Facebook Login**.
The media container sends `image_url`, `caption` and native `alt_text`, then uses
`media_publish`. `imageAlt` remains separate through save/queue/retry and has an
explicit 1,000-Unicode-code-point limit. It is not appended to captions, silently
truncated or omitted on retry.

Instagram Login is a different contract; do not silently substitute it. App
permissions, compatible version/login path and approved accessible image origin
remain operator prerequisites. Never expose a private, confidential or eligibility
asset to satisfy an image URL requirement. Video/carousels are not supported.

Other publishing adapters are text-only and reject unsupported attachments rather
than discarding them. Multiple same-platform accounts and automatic publishing-token
renewal are not implemented. An expired authorization yields an honest setup/
authorization state; renew securely before an explicit retry.

## Live verification and failure states

Keep local loopback SMTP, fictional OAuth/provider responses and signed fixtures
separate from actual exchanges. Review `needs_setup`, `authorization_required`,
`failed`, queued retries and ambiguous `needs_review` outcomes. A source release
does not authorize outreach, payments or advertising on an installed site.

Public provider references:

- <https://postmarkapp.com/support/article/1125-custom-metadata-faq>
- <https://postmarkapp.com/developer/webhooks/spam-complaint-webhook>
- <https://postmarkapp.com/developer/webhooks/webhooks-overview>
- <https://developers.facebook.com/documentation/instagram-platform/content-publishing>
- <https://docs.stripe.com/webhooks>
