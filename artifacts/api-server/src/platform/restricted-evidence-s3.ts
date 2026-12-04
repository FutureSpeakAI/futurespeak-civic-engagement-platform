/** Experimental S3 transport; never registered as a general-media or HTTP route. */
import {GetBucketVersioningCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, type S3Client} from "@aws-sdk/client-s3";
import {EvidenceEnvelopeCodec, MAX_RECORD, deletedRecord, fail, parts, type EvidenceRef, type SealedEvidence, type RestrictedEvidenceStore, type EvidenceKeyring} from "./restricted-evidence-core";

/** The injected client must be explicitly configured for a dedicated private
 * bucket, trusted endpoint and least-privilege service identity. The operator
 * must prove strong consistency and conditional-write semantics on that provider.
 * Versioned or previously versioned buckets are refused (old versions could
 * retain deleted evidence). Bucket configuration must not change during use.
 */
export class S3RestrictedEvidenceStore implements RestrictedEvidenceStore {
  private readonly codec: EvidenceEnvelopeCodec;
  get namespaceId() { return this.codec.namespaceId; }
  constructor(private readonly client: S3Client, private readonly bucket: string, namespaceId: string, keyring: EvidenceKeyring) {
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) fail();
    this.codec = new EvidenceEnvelopeCodec(namespaceId, keyring);
  }
  private key(ref: EvidenceRef) {
    return `restricted-evidence/v2/${this.codec.namespaceId}/${parts(ref).join("/")}.state`;
  }
  private async assertUnversioned(signal: AbortSignal) {
    const result = await this.client.send(new GetBucketVersioningCommand({Bucket: this.bucket}), {abortSignal: signal});
    if (result.Status !== undefined || result.MFADelete !== undefined) fail();
  }
  async seal(ref: EvidenceRef, bytes: Buffer): Promise<SealedEvidence> {
    const reference = {...ref}, key = this.key(reference), {record, metadata} = this.codec.seal(reference, bytes);
    const signal = AbortSignal.timeout(15000);
    await this.assertUnversioned(signal);
    await this.client.send(new PutObjectCommand({Bucket: this.bucket, Key: key, Body: record,
      ContentType: "application/octet-stream", ContentLength: record.length, CacheControl: "no-store", IfNoneMatch: "*"}), {abortSignal: signal});
    return metadata;
  }
  async read(ref: EvidenceRef): Promise<Buffer> {
    const reference = {...ref}, key = this.key(reference), signal = AbortSignal.timeout(15000);
    await this.assertUnversioned(signal);
    const result = await this.client.send(new GetObjectCommand({Bucket: this.bucket, Key: key}), {abortSignal: signal});
    const body = result.Body as (AsyncIterable<Uint8Array> & {destroy?: () => void}) | undefined;
    const abort = () => body?.destroy?.();
    signal.addEventListener("abort", abort, {once: true});
    try {
      if (signal.aborted || !body || typeof body[Symbol.asyncIterator] !== "function" || !result.ETag ||
          !Number.isInteger(result.ContentLength) || result.ContentLength! <= 0 || result.ContentLength! > MAX_RECORD) fail();
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of body) {
        if (signal.aborted || !(chunk instanceof Uint8Array)) fail();
        length += chunk.byteLength;
        if (length > MAX_RECORD || length > result.ContentLength!) fail();
        chunks.push(Buffer.from(chunk));
      }
      if (length !== result.ContentLength) fail();
      const plain = this.codec.open(reference, Buffer.concat(chunks, length));
      try {
        // Conditional current-state check detects a concurrent tombstone PUT.
        const current = await this.client.send(new HeadObjectCommand({Bucket: this.bucket, Key: key, IfMatch: result.ETag}), {abortSignal: signal});
        if (signal.aborted || current.ETag !== result.ETag) fail();
        return plain;
      } catch (e) { plain.fill(0); throw e; }
    } finally { signal.removeEventListener("abort", abort); body?.destroy?.(); }
  }
  async tombstoneAbsent(ref: EvidenceRef): Promise<void> {
    const key = this.key({...ref}), record = deletedRecord(), signal = AbortSignal.timeout(15000);
    await this.assertUnversioned(signal);
    await this.client.send(new PutObjectCommand({Bucket: this.bucket, Key: key, Body: record,
      ContentType: "application/octet-stream", ContentLength: record.length, CacheControl: "no-store", IfNoneMatch: "*"}), {abortSignal: signal});
  }
  async remove(ref: EvidenceRef): Promise<void> {
    const key = this.key({...ref}), record = deletedRecord(), signal = AbortSignal.timeout(15000);
    await this.assertUnversioned(signal);
    // Never delete the state key: a later conditional seal must see a tombstone.
    await this.client.send(new PutObjectCommand({Bucket: this.bucket, Key: key, Body: record,
      ContentType: "application/octet-stream", ContentLength: record.length, CacheControl: "no-store"}), {abortSignal: signal});
  }
}
