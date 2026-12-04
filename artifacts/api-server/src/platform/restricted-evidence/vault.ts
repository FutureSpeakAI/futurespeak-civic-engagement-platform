import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import sharp from "sharp";
import {
  assertEvidenceKey, EvidenceStorageError, MAX_ENVELOPE_BYTES, MAX_EVIDENCE_BYTES,
  type EvidenceContext, type EvidenceKeyring, type EvidenceObjectStore, type EvidenceReceipt,
} from "./contracts";
import { KEY_ID } from "./keyring";

const PURPOSE = "membership-evidence";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const invalid = () => new EvidenceStorageError("invalid", "Invalid restricted evidence upload or context.");
const corrupt = () => new EvidenceStorageError("integrity", "Restricted evidence could not be authenticated. Access is denied.");
const keyUnavailable = () => new EvidenceStorageError("key-unavailable", "The required restricted evidence key is unavailable or revoked.");

function validateContext(context: EvidenceContext): void {
  if (!context || !UUID.test(context.sourceId) || !UUID.test(context.applicationId) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(context.subjectId) ||
      !["image/png", "image/jpeg", "image/webp"].includes(context.contentType) ||
      !Number.isSafeInteger(context.expectedSize) || context.expectedSize < 1 || context.expectedSize > MAX_EVIDENCE_BYTES ||
      !Number.isFinite(Date.parse(context.expiresAt)) || new Date(context.expiresAt).toISOString() !== context.expiresAt) throw invalid();
}
function contextHash(context: EvidenceContext): string {
  validateContext(context);
  return digest(JSON.stringify([context.sourceId, context.applicationId, context.subjectId, context.contentType, context.expectedSize, context.expiresAt]));
}
function validateKeyContext(key: string, context: EvidenceContext): void {
  assertEvidenceKey(key);
  validateContext(context);
  if (key !== `eligibility/${context.sourceId}/incoming` && key !== `eligibility/${context.sourceId}/sealed`) throw invalid();
}
function exactKeys(value: any, keys: string[]): boolean {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
function decode(value: unknown, size?: number): Buffer {
  if (typeof value !== "string" || value.length > MAX_ENVELOPE_BYTES) throw corrupt();
  const b = Buffer.from(value, "base64");
  if (b.toString("base64") !== value || (size !== undefined && b.length !== size)) throw corrupt();
  return b;
}
function encrypt(key: Buffer, bytes: Buffer, aad: Buffer) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}
function decrypt(key: Buffer, value: any, aad: Buffer): Buffer {
  if (!exactKeys(value, ["iv", "tag", "data"])) throw corrupt();
  const decipher = createDecipheriv("aes-256-gcm", key, decode(value.iv, 12));
  decipher.setAuthTag(decode(value.tag, 16));
  decipher.setAAD(aad);
  return Buffer.concat([decipher.update(decode(value.data)), decipher.final()]);
}
function wrappingKey(ring: EvidenceKeyring, id: string): Buffer {
  const key = ring.keys.get(id);
  if (!KEY_ID.test(id) || !key || key.length !== 32 || ring.revokedKeyIds.has(id)) throw keyUnavailable();
  return key;
}

/** No database/global environment imports: local operation never initializes Replit. */
export class EvidenceVault {
  constructor(
    private readonly store: EvidenceObjectStore,
    private readonly getKeyring: () => Promise<EvidenceKeyring>,
    private readonly now: () => number = Date.now,
  ) {}

  get fingerprint(): string { return this.store.fingerprint; }

  private active(context: EvidenceContext): void {
    validateContext(context);
    if (Date.parse(context.expiresAt) <= this.now()) throw new EvidenceStorageError("expired", "Restricted evidence has expired.");
  }
  private async notDeleted(sourceId: string): Promise<void> {
    if (!UUID.test(sourceId)) throw invalid();
    if (await this.store.get(`eligibility/${sourceId}/tombstone`) !== null)
      throw new EvidenceStorageError("deleted", "Restricted evidence was deleted and cannot be recreated.");
  }
  private async encode(key: string, context: EvidenceContext, bytes: Buffer): Promise<Buffer> {
    validateKeyContext(key, context);
    if (!bytes.length || bytes.length > MAX_EVIDENCE_BYTES) throw invalid();
    const ring = await this.getKeyring(), keyId = ring.activeKeyId;
    const header = { version: 1, purpose: PURPOSE, namespace: this.fingerprint, objectKey: key, contextHash: contextHash(context), keyId };
    const aad = Buffer.from(JSON.stringify(header)), dek = randomBytes(32);
    try {
      const content = encrypt(dek, Buffer.concat([Buffer.from(digest(bytes), "hex"), bytes]), Buffer.concat([Buffer.from("content:"), aad]));
      const wrappedKey = encrypt(wrappingKey(ring, keyId), dek, Buffer.concat([Buffer.from("wrap:"), aad]));
      const encoded = Buffer.from(JSON.stringify({ header, wrappedKey, content }));
      if (encoded.length > MAX_ENVELOPE_BYTES) throw invalid();
      return encoded;
    } finally { dek.fill(0); }
  }
  private async decode(key: string, context: EvidenceContext, encoded: Buffer, namespace = this.fingerprint): Promise<{ bytes: Buffer; receipt: EvidenceReceipt }> {
    validateKeyContext(key, context);
    if (!/^[a-f0-9]{64}$/.test(namespace) || !encoded.length || encoded.length > MAX_ENVELOPE_BYTES) throw corrupt();
    let dek: Buffer | undefined;
    try {
      const value = JSON.parse(encoded.toString("utf8"));
      if (!exactKeys(value, ["header", "wrappedKey", "content"]) ||
          !exactKeys(value.header, ["version", "purpose", "namespace", "objectKey", "contextHash", "keyId"])) throw corrupt();
      const h = value.header;
      if (h.version !== 1 || h.purpose !== PURPOSE || h.namespace !== namespace || h.objectKey !== key ||
          h.contextHash !== contextHash(context) || typeof h.keyId !== "string") throw corrupt();
      const aad = Buffer.from(JSON.stringify({ version: h.version, purpose: h.purpose, namespace: h.namespace, objectKey: h.objectKey, contextHash: h.contextHash, keyId: h.keyId }));
      const ring = await this.getKeyring();
      dek = decrypt(wrappingKey(ring, h.keyId), value.wrappedKey, Buffer.concat([Buffer.from("wrap:"), aad]));
      if (dek.length !== 32) throw corrupt();
      const plain = decrypt(dek, value.content, Buffer.concat([Buffer.from("content:"), aad]));
      if (plain.length <= 32 || plain.length > MAX_EVIDENCE_BYTES + 32) throw corrupt();
      const bytes = Buffer.from(plain.subarray(32)), hash = createHash("sha256").update(bytes).digest();
      if (!timingSafeEqual(hash, plain.subarray(0, 32))) throw corrupt();
      plain.fill(0);
      return { bytes, receipt: { sha256: hash.toString("hex"), bytes: bytes.length, keyId: h.keyId } };
    } catch (error) {
      if (error instanceof EvidenceStorageError && error.code === "key-unavailable") throw error;
      throw corrupt();
    } finally { dek?.fill(0); }
  }
  private async clean(context: EvidenceContext, data: Buffer): Promise<Buffer> {
    if (!Buffer.isBuffer(data) || data.length !== context.expectedSize || data.length > MAX_EVIDENCE_BYTES) throw invalid();
    try {
      const image = sharp(data, { limitInputPixels: 16000000, failOn: "warning" }), meta = await image.metadata();
      const types: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
      if (types[meta.format || ""] !== context.contentType || (meta.pages || 1) !== 1) throw invalid();
      // Persist only decoded/re-encoded bytes. EXIF, GPS and arbitrary trailing data are discarded.
      const cleaned = await image.rotate().toBuffer();
      if (!cleaned.length || cleaned.length > MAX_EVIDENCE_BYTES) throw invalid();
      return cleaned;
    } catch { throw new EvidenceStorageError("invalid", "Supply one redacted PNG, JPEG or WebP image within the size and pixel limits."); }
  }
  private async writeOnce(key: string, context: EvidenceContext, bytes: Buffer): Promise<EvidenceReceipt> {
    this.active(context);
    await this.notDeleted(context.sourceId);
    const encoded = await this.encode(key, context, bytes);
    await this.store.putIfAbsent(key, encoded);
    // A concurrent writer or retry must contain exactly the same immutable bytes.
    const saved = await this.store.get(key);
    if (!saved) throw new EvidenceStorageError("unavailable", "Restricted evidence could not be verified after writing.");
    const verified = await this.decode(key, context, saved);
    if (verified.receipt.sha256 !== digest(bytes)) throw new EvidenceStorageError("conflict", "An immutable evidence object already exists with different bytes.");
    try { await this.notDeleted(context.sourceId); }
    catch (error) {
      // A confirmed tombstone warrants cleanup. A timeout or outage does not
      // authorize erasing an existing immutable object during an identical retry.
      if (error instanceof EvidenceStorageError && error.code === "deleted")
        await this.store.delete(key).catch(() => {});
      throw error;
    }
    this.active(context);
    return verified.receipt;
  }

  async upload(context: EvidenceContext, data: Buffer): Promise<EvidenceReceipt> {
    this.active(context);
    await this.notDeleted(context.sourceId);
    const key = `eligibility/${context.sourceId}/incoming`;
    // A sealed source cannot receive another upload, even while a DB retry is pending.
    if (await this.store.get(`eligibility/${context.sourceId}/sealed`))
      throw new EvidenceStorageError("conflict", "This evidence has already been sealed.");
    const receipt = await this.writeOnce(key, context, await this.clean(context, data));
    if (await this.store.get(`eligibility/${context.sourceId}/sealed`)) {
      await this.store.delete(key);
      throw new EvidenceStorageError("conflict", "This evidence has already been sealed.");
    }
    await this.notDeleted(context.sourceId);
    this.active(context);
    return receipt;
  }

  async seal(context: EvidenceContext): Promise<EvidenceReceipt> {
    this.active(context);
    await this.notDeleted(context.sourceId);
    const key = `eligibility/${context.sourceId}/sealed`, incoming = `eligibility/${context.sourceId}/incoming`;
    const sealed = await this.store.get(key);
    if (sealed) {
      const { receipt } = await this.decode(key, context, sealed);
      await this.store.delete(incoming);
      await this.notDeleted(context.sourceId);
      this.active(context);
      return receipt; // Safe retry after object write succeeded but the DB commit failed.
    }
    const staged = await this.store.get(incoming);
    if (!staged) throw new EvidenceStorageError("unavailable", "The evidence upload is missing or incomplete.");
    const plain = await this.decode(incoming, context, staged);
    const receipt = await this.writeOnce(key, context, plain.bytes);
    await this.store.delete(incoming);
    await this.notDeleted(context.sourceId);
    this.active(context);
    return receipt;
  }

  async read(key: string, context: EvidenceContext): Promise<Buffer> {
    this.active(context);
    if (!key.endsWith("/sealed")) throw invalid();
    await this.notDeleted(context.sourceId);
    const encoded = await this.store.get(key);
    if (!encoded) throw new EvidenceStorageError("unavailable", "Restricted evidence is missing or unavailable.");
    const plain = await this.decode(key, context, encoded);
    this.active(context);
    await this.notDeleted(context.sourceId);
    this.active(context);
    return plain.bytes;
  }

  async remove(key: string): Promise<void> {
    assertEvidenceKey(key);
    if (key.endsWith("/tombstone")) throw invalid();
    if (key.endsWith("/incoming")) { await this.store.delete(key); return; }
    const base = key.slice(0, -"sealed".length);
    // Durable denial is published before physical erasure and survives failed DB transactions.
    await this.store.putIfAbsent(`${base}tombstone`, Buffer.from('{"version":1,"deleted":true}'));
    await this.store.delete(key);
    await this.store.delete(`${base}incoming`);
  }

  async exportSealed(key: string, context: EvidenceContext): Promise<Buffer> {
    this.active(context);
    if (!key.endsWith("/sealed")) throw invalid();
    await this.notDeleted(context.sourceId);
    const encoded = await this.store.get(key);
    if (!encoded) throw new EvidenceStorageError("unavailable", "Restricted evidence is missing from the backup source.");
    await this.decode(key, context, encoded);
    await this.notDeleted(context.sourceId);
    this.active(context);
    return encoded; // Never plaintext; recovery keys are deliberately not included.
  }

  async verifyExportSealed(key: string, encoded: Buffer, context: EvidenceContext, sourceNamespace: string): Promise<void> {
    if (!key.endsWith("/sealed")) throw invalid();
    await this.decode(key, context, encoded, sourceNamespace);
  }

  /** Trusted isolated primitive. The operator CLI deliberately quarantines old backups. */
  async restoreSealed(key: string, encoded: Buffer, context: EvidenceContext, sourceNamespace: string): Promise<void> {
    this.active(context);
    if (!key.endsWith("/sealed") || sourceNamespace === this.fingerprint)
      throw new EvidenceStorageError("conflict", "Evidence recovery requires a different private namespace.");
    await this.notDeleted(context.sourceId);
    const plain = await this.decode(key, context, encoded, sourceNamespace);
    // No overwrite on restore, including an identical prior restore.
    const rebound = await this.encode(key, context, plain.bytes);
    if (!await this.store.putIfAbsent(key, rebound)) throw new EvidenceStorageError("conflict", "Evidence recovery refuses to overwrite existing objects.");
    try { await this.read(key, context); }
    catch (error) { await this.store.delete(key).catch(() => {}); throw error; }
  }
}
