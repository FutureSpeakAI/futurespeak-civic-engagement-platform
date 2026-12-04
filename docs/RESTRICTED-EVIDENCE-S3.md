# Experimental S3 evidence transport

The local and S3 transports share one sealed record codec and the same
opaque reference and keyring contract. This does not change the existing
native eligibility-store API or ordinary intake lock.

S3 uses an injected AWS SDK client and a dedicated private bucket. No
public URLs, presigned downloads, general-media fallback, real provider
credentials, or bucket creation is performed by this component. The
operator must provision a private bucket, trusted TLS endpoint, explicit
credentials with least privilege, and protected keys. Metadata and opaque
identifiers remain sensitive even when content is encrypted.

A successful seal uses PutObject If-None-Match: * on the single state key.
Removal replaces that key with a tombstone, never DeleteObject. Reads
authenticate the record, bound the stream to the declared length and
limit, then conditionally HEAD the current object with its ETag. The
adapter refuses enabled or suspended bucket versioning because earlier
versions may retain deleted ciphertext. Bucket configuration must not
change during use. Provider errors fail closed; an uncertain write needs
reconciliation, not automatic overwrite.

This is a candidate implementation against the installed SDK, not proof
that a specific S3-compatible endpoint supports strong consistency,
conditional writes, permissions, timeout cancellation, or physical
deletion. The unit tests inject an in-memory strongly consistent SDK
command handler; they are not live provider tests. Require a disposable
private provider fixture that proves all these assumptions and version
retention behavior before supporting an endpoint. A provider that fails
those checks is unsupported, not a reason to remove conditions.

The local store's original ten synthetic cases were rerun after extracting
the codec using Linux / Node 22.16.0 / TypeScript 5.8.3 under an
unprivileged user, all passed. The S3 suite adds eight synthetic cases
covering command conditions, concurrent seal/delete, final ETag check,
context substitution and corruption, uncertain writes/outage, versioning
rejection, bounded streams, and shared-format interoperability. Consult
the GitHub Actions run for exact candidate results.

Same-namespace record compatibility is not backup/restore certification.
A distinct-namespace restore must authenticate/decrypt/reseal with a
separate keyring, verify database references/digests, and honor current
expiry/deletion ledgers. Retention, rewrap/key recovery, durable audit,
case assignment and application integration remain gates. Ordinary intake
must stay locked.
