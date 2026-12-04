/**
 * Portable restricted-evidence storage foundation. Distinct from general media.
 * Deliberately NOT wired into ordinary intake. No real evidence may be accepted
 * until authorization, retention, audit, backup and restore gates are verified.
 *
 * The caller must enforce session MFA, reviewer assignment and case membership
 * before invoking operations. This backend is not an authorization service.
 */
import {createHash, createCipheriv, createDecipheriv, randomBytes} from "node:crypto";
import {mkdir, open, readFile, realpath, rename, rm, stat} from "node:fs/promises";
import {join, resolve, sep} from "node:path";

export type EvidenceRef = {tenantId: string; caseId: string; evidenceId: string};
export type SealedEvidence = {sha256: string; bytes: number; keyId: string};
export interface RestrictedEvidenceStore {
  seal(ref: EvidenceRef, bytes: Buffer): Promise<SealedEvidence>;
  read(ref: EvidenceRef): Promise<Buffer>;
  remove(ref: EvidenceRef): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES = 3 * 1024 * 1024;
function components(ref: EvidenceRef) {
  const parts = [ref.tenantId, ref.caseId, ref.evidenceId];
  if (!parts.every(p => UUID.test(p))) throw new Error("Invalid evidence reference");
  return parts.map(p => p.toLowerCase());
}
function sha(bytes: Buffer) { return createHash("sha256").update(bytes).digest("hex"); }
function unavailable(): never { throw new Error("Restricted evidence storage unavailable"); }

/** Supply key material from a protected secret manager; never from source control. */
export class LocalRestrictedEvidenceStore implements RestrictedEvidenceStore {
  private readonly root: string;
  constructor(root: string, private readonly keyId: string, private readonly key: Buffer) {
    if (!resolve(root).startsWith(sep) || !/^[A-Za-z0-9_-]{1,64}$/.test(keyId) || key.length !== 32) {
      throw new Error("Invalid restricted evidence configuration");
    }
    this.root = resolve(root);
  }
  private paths(ref: EvidenceRef) {
    const [tenant, caseId, id] = components(ref);
    const dir = join(this.root, tenant, caseId);
    return {dir, object: join(dir, id + ".sealed"), tombstone: join(dir, id + ".deleted")};
  }
  private async ensureRoot() {
    await mkdir(this.root, {recursive: true, mode: 0o700});
    const s = await stat(this.root);
    if (!s.isDirectory() || (s.mode & 0o077) !== 0 || await realpath(this.root) !== this.root) unavailable();
  }
  private async ensureDir(dir: string) {
    await this.ensureRoot();
    await mkdir(dir, {recursive: true, mode: 0o700});
    let current = this.root;
    for (const component of dir.slice(this.root.length + 1).split(sep)) {
      current = join(current, component);
      const s = await stat(current);
      if (!s.isDirectory() || (s.mode & 0o077) !== 0 || await realpath(current) !== current) unavailable();
    }
  }
  async seal(ref: EvidenceRef, bytes: Buffer): Promise<SealedEvidence> {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_BYTES) throw new Error("Invalid evidence size");
    const {dir, object, tombstone} = this.paths(ref);
    await this.ensureDir(dir);
    try { await stat(tombstone); throw new Error("Evidence has been deleted"); }
    catch (e: any) { if (e.code !== "ENOENT") throw e; }
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const hash = sha(bytes);
    const associated = Buffer.from(JSON.stringify({version: 1, keyId: this.keyId, ref: components(ref), hash, size: bytes.length}));
    cipher.setAAD(associated);
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
    const record = Buffer.from(JSON.stringify({
      version: 1, keyId: this.keyId, hash, size: bytes.length,
      iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    }));
    // Exclusive create. Repeated submissions cannot overwrite sealed evidence.
    const handle = await open(object, "wx", 0o600);
    try { await handle.writeFile(record); await handle.sync(); }
    catch (error) { await handle.close(); await rm(object, {force: true}); throw error; }
    await handle.close();
    return {sha256: hash, bytes: bytes.length, keyId: this.keyId};
  }
  async read(ref: EvidenceRef): Promise<Buffer> {
    const {object, tombstone} = this.paths(ref);
    try { await stat(tombstone); throw new Error("Evidence has been deleted"); }
    catch (e: any) { if (e.code !== "ENOENT") throw e; }
    const raw = await readFile(object);
    if (raw.length > 5 * 1024 * 1024) unavailable();
    const record = JSON.parse(raw.toString("utf8"));
    if (record.version !== 1 || record.keyId !== this.keyId || !UUID.test(ref.evidenceId) ||
        !/^[a-f0-9]{64}$/.test(record.hash) || !Number.isInteger(record.size) ||
        record.size <= 0 || record.size > MAX_BYTES) unavailable();
    const iv = Buffer.from(record.iv, "base64"), tag = Buffer.from(record.tag, "base64");
    if (iv.length !== 12 || tag.length !== 16) unavailable();
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    decipher.setAAD(Buffer.from(JSON.stringify({version: 1, keyId: this.keyId, ref: components(ref), hash: record.hash, size: record.size})));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(Buffer.from(record.ciphertext, "base64")), decipher.final()]);
    if (plain.length !== record.size || sha(plain) !== record.hash) unavailable();
    return plain;
  }
  async remove(ref: EvidenceRef): Promise<void> {
    const {dir, object, tombstone} = this.paths(ref);
    await this.ensureDir(dir);
    // Tombstone first: interrupted deletion stays inaccessible, never reopens.
    const handle = await open(tombstone, "wx", 0o600).catch(async (e: any) => {
      if (e.code === "EEXIST") return null;
      throw e;
    });
    if (handle) { await handle.writeFile("deleted\n"); await handle.sync(); await handle.close(); }
    await rm(object, {force: true});
  }
}
