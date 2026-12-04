/**
 * Experimental restricted-evidence foundation; NOT connected to HTTP intake.
 * Only trusted application services may call this interface after fresh case,
 * role and MFA authorization. A reference is not a bearer credential.
 */
import {createCipheriv, createDecipheriv, createHash, randomBytes} from "node:crypto";
import {constants} from "node:fs";
import {link, lstat, mkdir, open, realpath, rename, unlink} from "node:fs/promises";
import {isAbsolute, join, resolve} from "node:path";

export type EvidenceRef = {tenantId: string; caseId: string; evidenceId: string};
export type SealedEvidence = {sha256: string; bytes: number; keyId: string};
export interface RestrictedEvidenceStore {
  seal(ref: EvidenceRef, bytes: Buffer): Promise<SealedEvidence>;
  read(ref: EvidenceRef): Promise<Buffer>;
  remove(ref: EvidenceRef): Promise<void>;
}
export type EvidenceKeyring = {activeKeyId: string; keys: ReadonlyMap<string, Buffer>};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_RECORD = 4 * 1024 * 1024 + 4096;
const DELETED = Buffer.from("restricted-evidence-deleted-v2\n");
const uid = () => process.getuid?.();
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
function fail(): never { throw new Error("Restricted evidence storage unavailable or invalid"); }
function parts(ref: EvidenceRef) {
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

/** Linux only: root must be pre-provisioned, persistent, service-owned, mode 0700.
 * All ancestors must be trusted against replacement by other principals.
 * A hostile service UID/root or hostile mounted filesystem is outside this model.
 * Keyring is supplied out of band; retired keys may decrypt but never seal.
 */
export class LocalRestrictedEvidenceStore implements RestrictedEvidenceStore {
  private readonly root: string;
  private readonly namespaceId: string;
  private readonly activeKeyId: string;
  private readonly keys = new Map<string, Buffer>();
  constructor(root: string, namespaceId: string, keyring: EvidenceKeyring) {
    if (process.platform !== "linux" || uid() === undefined || !isAbsolute(root) || resolve(root) !== root || root === "/" ||
        !UUID.test(namespaceId) || !KEY_ID.test(keyring.activeKeyId)) fail();
    for (const [id, key] of keyring.keys) {
      if (!KEY_ID.test(id) || !Buffer.isBuffer(key) || key.length !== 32) fail();
      this.keys.set(id, Buffer.from(key));
    }
    if (!this.keys.has(keyring.activeKeyId)) fail();
    this.root = root;
    this.namespaceId = namespaceId;
    this.activeKeyId = keyring.activeKeyId;
  }
  private aad(ref: EvidenceRef, kid: string, purpose: string) {
    return Buffer.from(JSON.stringify(["restricted-evidence/v2", this.namespaceId, ...parts(ref), kid, purpose]));
  }
  private async checkDir(dir: string) {
    const s = await lstat(dir);
    if (!s.isDirectory() || s.uid !== uid() || (s.mode & 0o777) !== 0o700 || await realpath(dir) !== dir) fail();
  }
  private async directory(ref: EvidenceRef, create: boolean) {
    const [tenant, caseId, id] = parts(ref);
    let dir = this.root;
    await this.checkDir(dir);
    for (const component of [tenant, caseId]) {
      const parent = dir;
      dir = join(dir, component);
      if (create) {
        let created = false;
        try { await mkdir(dir, {mode: 0o700}); created = true; }
        catch (e) { if (code(e) !== "EEXIST") throw e; }
        if (created) await this.syncDir(parent);
      }
      await this.checkDir(dir);
    }
    return {dir, path: join(dir, id + ".state")};
  }
  private async syncDir(dir: string) {
    const h = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await h.sync(); } finally { await h.close(); }
  }
  private async prepare(dir: string, record: Buffer) {
    const tmp = join(dir, ".pending-" + randomBytes(16).toString("hex"));
    const h = await open(tmp, "wx", 0o600);
    try {
      try { await h.writeFile(record); await h.sync(); } finally { await h.close(); }
      return tmp;
    } catch (e) { await unlink(tmp).catch(() => {}); throw e; }
  }
  async seal(ref: EvidenceRef, bytes: Buffer): Promise<SealedEvidence> {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_BYTES) throw new Error("Invalid evidence size");
    const snapshot = Buffer.from(bytes);
    const reference = {...ref};
    const kid = this.activeKeyId;
    const dek = randomBytes(32);
    try {
      const payload = encrypt(dek, snapshot, this.aad(reference, kid, "payload"));
      const wrapped = encrypt(this.keys.get(kid)!, dek, this.aad(reference, kid, "wrap"));
      const record = Buffer.from(JSON.stringify({v: 2, kid, wrapped, payload}));
      if (record.length > MAX_RECORD) fail();
      const {dir, path} = await this.directory(reference, true);
      const tmp = await this.prepare(dir, record);
      try {
        // Atomic no-replace publication: a sealed object OR a tombstone wins.
        await link(tmp, path);
        await this.syncDir(dir);
      } finally { await unlink(tmp); }
      return {sha256: hash(snapshot), bytes: snapshot.length, keyId: kid};
    } finally { dek.fill(0); snapshot.fill(0); }
  }
  async read(ref: EvidenceRef): Promise<Buffer> {
    const reference = {...ref};
    const {path} = await this.directory(reference, false);
    const h = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const s = await h.stat();
      if (!s.isFile() || s.uid !== uid() || (s.mode & 0o777) !== 0o600 || s.size <= 0 || s.size > MAX_RECORD) fail();
      const raw = Buffer.alloc(s.size + 1);
      let offset = 0;
      while (offset < raw.length) {
        const {bytesRead} = await h.read(raw, offset, raw.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== s.size) fail();
      const data = raw.subarray(0, offset);
      if (data.equals(DELETED)) throw new Error("Evidence has been deleted");
      const record = JSON.parse(data.toString("utf8"));
      if (record.v !== 2 || typeof record.kid !== "string" || !KEY_ID.test(record.kid)) fail();
      const kek = this.keys.get(record.kid);
      if (!kek) fail();
      const dek = decrypt(kek, record.wrapped, this.aad(reference, record.kid, "wrap"), 32);
      try {
        const plain = decrypt(dek, record.payload, this.aad(reference, record.kid, "payload"));
        // A concurrent deletion atomically replaces the directory entry. Do not
        // return bytes from an already-replaced inode; reads already authorized
        // and completed before deletion cannot be retroactively recalled.
        const current = await lstat(path).catch(() => fail());
        if (current.dev !== s.dev || current.ino !== s.ino) { plain.fill(0); fail(); }
        return plain;
      } finally { dek.fill(0); }
    } finally { await h.close(); }
  }
  async remove(ref: EvidenceRef): Promise<void> {
    const {dir, path} = await this.directory({...ref}, true);
    const tmp = await this.prepare(dir, DELETED);
    try {
      // Atomic replacement prevents future seal(), even for a never-sealed ID.
      await rename(tmp, path);
      await this.syncDir(dir);
    } finally { await unlink(tmp).catch(e => { if (code(e) !== "ENOENT") throw e; }); }
  }
}
