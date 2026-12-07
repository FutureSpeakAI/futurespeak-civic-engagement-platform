# Independent restricted evidence key management

This candidate supports an operator-prepared protected keyring. The
application's real evidence intake remains locked; configuration is not
consent, review or permission to collect documents.

## Provisioning and rotation

Use a dedicated Linux service account. Pre-provision a canonical absolute
directory with mode 0700, owned by that account, outside the source tree,
public files, ordinary media, installation configuration and backup roots.
All ancestor directories and mounts must be trusted against replacement.
Use a different service-owned 0700 persistent evidence directory. Do not
point evidence storage at the general media root. The keyring is mode 0600.

From the repository's scripts package, as that service account:

```sh
export RESTRICTED_EVIDENCE_KEY_DIRECTORY=/protected/evidence-keys
cd scripts
node --import tsx evidence-keyring.mts initialize /protected/evidence-keys/first.json initial
node --import tsx evidence-keyring.mts rotate /protected/evidence-keys/next.json rotated /protected/evidence-keys/first.json
```

These commands write new exclusive files only. They do not activate them,
modify an existing file, print keys, access the DB, or contact a provider.
Rotation retains all historical wrapping keys; a fresh key is selected for
new seals. Stop all services before changing the keyring reference. Retain
independently encrypted, access-controlled recovery copies and verify both
the old and new keyrings against a synthetic recovery fixture. Do not remove
historical keys while any retained object or backup depends on them. The
candidate does not automate rewrap, retirement, key escrow or backup purge.
A lost key is a data loss, never grounds to bypass authentication. A crash
may leave a protected pending keyring; reconcile it offline.

## Maintenance-only configuration

Set RESTRICTED_EVIDENCE_MODE=maintenance-only only in a reviewed environment
with its existing EXPECTED_DATABASE_FINGERPRINT pin. Supply an independent
RESTRICTED_EVIDENCE_NAMESPACE UUID, backend local or s3, and a protected
RESTRICTED_EVIDENCE_KEYRING_FILE. For local, set RESTRICTED_EVIDENCE_ROOT.
For S3 supply a dedicated bucket (not S3_BUCKET), region, and independent
scoped access/secret credentials; optional custom endpoint must use HTTPS.
No ambient AWS credential fallback. TLS, bucket policy, unversioned
operation, retention and provider deletion behavior require an operator
test against that actual service. The maintenance store exposes only
remove; it cannot seal or read. A misconfigured backend fails closed.
Ordinary upload/read paths remain guarded by the disposable fixture check.

Production intake is not approved. The independent high-water ledger,
whole-DB plus restricted-object recovery integration, backup retention,
and operator policies still need acceptance. Do not interpret a key file,
a mode value, or a unit test as operational certification.
