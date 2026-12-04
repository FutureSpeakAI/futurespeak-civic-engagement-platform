import {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import {
  assertEvidenceKey, EvidenceStorageError, MAX_ENVELOPE_BYTES, type EvidenceObjectStore,
} from "./contracts";

type Command = PutObjectCommand | GetObjectCommand | DeleteObjectCommand | ListObjectsV2Command;
export interface EvidenceS3Transport {
  send(command: Command, options?: { abortSignal?: AbortSignal }): Promise<any>;
}
export interface S3EvidenceStoreOptions {
  /** A private bucket and dedicated installation prefix; never general media. */
  bucket: string;
  prefix: string;
  endpoint: string;
  region: string;
  forcePathStyle?: boolean;
  credentials?: S3ClientConfig["credentials"];
  /** Injection is for contract/failure tests, not proof of provider behavior. */
  client?: EvidenceS3Transport;
  timeoutMs?: number;
  maxObjects?: number;
  /** Explicit loopback-only synthetic service testing; HTTPS otherwise. */
  allowInsecureLoopback?: boolean;
}
const unavailable = () => new EvidenceStorageError("unavailable", "The private evidence object service is unavailable. Retry safely.");
function safeError(error: unknown): never {
  if (error instanceof EvidenceStorageError) throw error;
  throw unavailable();
}
function missing(error: any): boolean {
  return error?.name === "NoSuchKey" || error?.Code === "NoSuchKey" ||
    error?.name === "NotFound" && error?.$metadata?.httpStatusCode === 404;
}

/**
 * S3-compatible ciphertext transport. The configured provider MUST support
 * atomic If-None-Match writes; unsupported providers fail, never fall back.
 * See https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html.
 * Deletion affects the current version only; provider backup/version retention
 * remains an operator obligation. No download or upload URLs are exposed.
 */
export class S3EvidenceObjectStore implements EvidenceObjectStore {
  readonly fingerprint: string;
  private readonly client: EvidenceS3Transport;
  private readonly bucket: string;
  private readonly prefix: string;
  private readonly timeoutMs: number;
  private readonly maxObjects: number;

  constructor(options: S3EvidenceStoreOptions) {
    let endpoint: URL;
    try { endpoint = new URL(options.endpoint); } catch { throw unavailable(); }
    const insecureTest = options.allowInsecureLoopback === true && process.env.NODE_ENV === "test" &&
      endpoint.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(endpoint.hostname);
    if (endpoint.protocol !== "https:" && !insecureTest || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== "/" ||
        !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(options.bucket) ||
        !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(options.prefix) || options.prefix.length > 512 ||
        /^(uploads|validated)(?:\/|$)/.test(options.prefix) || !/^[a-z0-9-]{1,80}$/.test(options.region)) throw unavailable();
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxObjects = options.maxObjects ?? 100_000;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 120_000 ||
        !Number.isSafeInteger(this.maxObjects) || this.maxObjects < 1 || this.maxObjects > 1_000_000) throw unavailable();
    if (!options.client && !options.credentials) throw unavailable();
    this.bucket = options.bucket;
    this.prefix = `${options.prefix}/`;
    this.client = options.client ?? new S3Client({ endpoint: endpoint.origin, region: options.region,
      forcePathStyle: options.forcePathStyle ?? false, credentials: options.credentials,
      maxAttempts: 2 });
    this.fingerprint = createHash("sha256").update(JSON.stringify([
      "restricted-evidence:s3:v1", endpoint.origin, this.bucket, this.prefix,
    ])).digest("hex");
  }

  private objectKey(key: string): string { assertEvidenceKey(key); return this.prefix + key; }

  private async bounded<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let rejectTimeout!: (error: Error) => void;
    const timeout = new Promise<never>((_resolve, reject) => { rejectTimeout = reject; });
    const timer = setTimeout(() => { controller.abort(); rejectTimeout(unavailable()); }, this.timeoutMs);
    try { return await Promise.race([work(controller.signal), timeout]); }
    catch (error) { return safeError(error); }
    finally { clearTimeout(timer); }
  }

  async get(key: string): Promise<Buffer | null> {
    const Key = this.objectKey(key);
    return this.bounded(async signal => {
      let result: any;
      try { result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key }), { abortSignal: signal }); }
      catch (error) { if (missing(error)) return null; throw error; }
      const body = result.Body;
      const close = () => { if (typeof body?.destroy === "function") body.destroy(); };
      signal.addEventListener("abort", close, { once: true });
      try {
        if (result.ContentLength !== undefined && (!Number.isSafeInteger(result.ContentLength) || result.ContentLength < 1 || result.ContentLength > MAX_ENVELOPE_BYTES)) throw unavailable();
        if (result.ContentEncoding && result.ContentEncoding !== "identity") throw unavailable();
        if (!body || (!Buffer.isBuffer(body) && !(body instanceof Uint8Array) && typeof body[Symbol.asyncIterator] !== "function")) throw unavailable();
        const chunks: Buffer[] = []; let total = 0;
        const stream = Buffer.isBuffer(body) || body instanceof Uint8Array ? [body] : body;
        for await (const chunk of stream) {
          if (signal.aborted) throw unavailable();
          if (!(chunk instanceof Uint8Array)) throw unavailable();
          total += chunk.byteLength;
          if (total > MAX_ENVELOPE_BYTES) throw unavailable();
          chunks.push(Buffer.from(chunk));
        }
        if (total < 1 || result.ContentLength !== undefined && total !== result.ContentLength) throw unavailable();
        return Buffer.concat(chunks, total);
      } finally { signal.removeEventListener("abort", close); close(); }
    });
  }

  async putIfAbsent(key: string, bytes: Buffer): Promise<boolean> {
    const Key = this.objectKey(key);
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_ENVELOPE_BYTES)
      throw new EvidenceStorageError("invalid", "Invalid encrypted evidence size.");
    return this.bounded(async signal => {
      try {
        await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key, Body: bytes,
          ContentLength: bytes.length, ContentType: "application/octet-stream", CacheControl: "no-store",
          ChecksumSHA256: createHash("sha256").update(bytes).digest("base64"), IfNoneMatch: "*" }), { abortSignal: signal });
        return true;
      } catch (error: any) {
        if (error?.$metadata?.httpStatusCode === 412 || error?.name === "PreconditionFailed") return false;
        // 409 can mean a conflicting delete, not an existing immutable object.
        // Treat it as unavailable and let the caller reconcile; never overwrite.
        throw error;
      }
    });
  }

  async delete(key: string): Promise<void> {
    const Key = this.objectKey(key);
    await this.bounded(async signal => {
      try { await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key }), { abortSignal: signal }); }
      catch (error) { if (!missing(error)) throw error; }
    });
  }

  async list(): Promise<string[]> {
    return this.bounded(async signal => {
      const keys = new Set<string>(), tokens = new Set<string>();
      let ContinuationToken: string | undefined;
      do {
        const page = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket,
          Prefix: `${this.prefix}eligibility/`, MaxKeys: Math.min(1000, this.maxObjects + 1), ContinuationToken }), { abortSignal: signal });
        if (typeof page.IsTruncated !== "boolean" || page.Contents !== undefined && !Array.isArray(page.Contents)) throw unavailable();
        for (const object of page.Contents ?? []) {
          if (typeof object.Key !== "string" || !object.Key.startsWith(this.prefix)) throw unavailable();
          const key = object.Key.slice(this.prefix.length); assertEvidenceKey(key);
          if (keys.has(key) || keys.size >= this.maxObjects) throw new EvidenceStorageError("unavailable", "Private evidence enumeration is incomplete or exceeds its configured safety bound.");
          keys.add(key);
        }
        if (!page.IsTruncated) return [...keys].sort();
        if (typeof page.NextContinuationToken !== "string" || !page.NextContinuationToken || page.NextContinuationToken.length > 2048 ||
            tokens.has(page.NextContinuationToken) || tokens.size >= this.maxObjects + 1) throw unavailable();
        const nextToken: string = page.NextContinuationToken;
        ContinuationToken = nextToken; tokens.add(nextToken);
      } while (true);
    });
  }
}
