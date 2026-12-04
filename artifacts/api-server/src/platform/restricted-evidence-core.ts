/** Backend-independent sealed record format; not an application authorization layer. */
import {createCipheriv, createDecipheriv, createHash, randomBytes} from "node:crypto";

export type EvidenceRef = {tenantId: string; caseId: string; evidenceId: string};
export type SealedEvidence = {sha256: string; bytes: number; keyId: string};
export interface RestrictedEvidenceStore {
  readonly namespaceId: string;
  seal(ref: EvidenceRef, bytes: Buffer): Promise<SealedEvidence>;
  read(ref: EvidenceRef): Promise<Buffer>;
  remove(ref: EvidenceRef): Promise<void>;
  tombstoneAbsent(ref: EvidenceRef): Promise<void>;
}
export type EvidenceKeyring = {activeKeyId: string; keys: ReadonlyMap<string, Buffer>};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_BYTES = 3 * 1024 * 1024;
export const MAX_RECORD = 4 * 1024 * 1024 + 4096;
const DELETED = Buffer.from("restricted-evidence-deleted-v2\n");
export function deletedRecord() { return Buffer.from(DELETED); }
export function fail(): never { throw new Error("Restricted evidence storage unavailable or invalid"); }
export function parts(ref: EvidenceRef) {
  const values = [ref.tenantId, ref.caseId, ref.evidenceId];
  if (!values.every(v => typeof v === "string" && UUID.test(v))) throw new Error("Invalid evidence reference");
  return values;
}
function hash(bytes: Buffer) { return createHash("sha256").update(bytes).digest("hex"); }
function decode(value: unknown, size?: number) {
  if (typeof value !== "string" || value.length > MAX_RECORD) fail();
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value || (size !== undefined && bytes.length !== size)) fail();
  return bytes;
}
function encrypt(key: Buffer, data: Buffer, aad: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  return {iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: ciphertext.toString("base64")};
}
function decrypt(key: Buffer, record: {iv: unknown; tag: unknown; data: unknown}, aad: Buffer, size?: number) {
  const ciphertext = decode(record.data, size);
  if (ciphertext.length === 0 || ciphertext.length > MAX_BYTES) fail();
  const decipher = createDecipheriv("aes-256-gcm", key, decode(record.iv, 12));
  decipher.setAAD(aad);
  decipher.setAuthTag(decode(record.tag, 16));
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** The namespace is an installation identifier, not a credential. Key material
 * is supplied by the trusted operator. All backends use the same AAD format. */
export class EvidenceEnvelopeCodec {
  readonly namespaceId: string;
  private readonly activeKeyId: string;
  private readonly keys = new Map<string, Buffer>();
  constructor(namespaceId: string, keyring: EvidenceKeyring) {
    if (!UUID.test(namespaceId) || !KEY_ID.test(keyring.activeKeyId)) fail();
    for (const [id, key] of keyring.keys) {
      if (!KEY_ID.test(id) || !Buffer.isBuffer(key) || key.length !== 32) fail();
      this.keys.set(id, Buffer.from(key));
    }
    if (!this.keys.has(keyring.activeKeyId)) fail();
    this.namespaceId = namespaceId;
    this.activeKeyId = keyring.activeKeyId;
  }
  private aad(ref: EvidenceRef, kid: string, purpose: string) {
    return Buffer.from(JSON.stringify(["restricted-evidence/v2", this.namespaceId, ...parts(ref), kid, purpose]));
  }
  seal(ref: EvidenceRef, bytes: Buffer): {record: Buffer; metadata: SealedEvidence} {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_BYTES) throw new Error("Invalid evidence size");
    parts(ref);
    const snapshot = Buffer.from(bytes), kid = this.activeKeyId, dek = randomBytes(32);
    try {
      const payload = encrypt(dek, snapshot, this.aad(ref, kid, "payload"));
      const wrapped = encrypt(this.keys.get(kid)!, dek, this.aad(ref, kid, "wrap"));
      const record = Buffer.from(JSON.stringify({v: 2, kid, wrapped, payload}));
      if (record.length > MAX_RECORD) fail();
      return {record, metadata: {sha256: hash(snapshot), bytes: snapshot.length, keyId: kid}};
    } finally { dek.fill(0); snapshot.fill(0); }
  }
  open(ref: EvidenceRef, record: Buffer): Buffer {
    parts(ref);
    if (!Buffer.isBuffer(record) || record.length === 0 || record.length > MAX_RECORD) fail();
    if (record.equals(DELETED)) throw new Error("Evidence has been deleted");
    try {
      const parsed = JSON.parse(record.toString("utf8"));
      if (parsed.v !== 2 || typeof parsed.kid !== "string" || !KEY_ID.test(parsed.kid)) fail();
      const kek = this.keys.get(parsed.kid);
      if (!kek) fail();
      const dek = decrypt(kek, parsed.wrapped, this.aad(ref, parsed.kid, "wrap"), 32);
      try { return decrypt(dek, parsed.payload, this.aad(ref, parsed.kid, "payload")); }
      finally { dek.fill(0); }
    } catch { fail(); }
  }
}
