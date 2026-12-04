/**
 * Experimental restricted-evidence foundation; NOT connected to HTTP intake.
 * Only trusted application services may call this interface after fresh case,
 * role and MFA authorization. A reference is not a bearer credential.
 */
import {randomBytes} from "node:crypto";
import {constants} from "node:fs";
import {link, lstat, mkdir, open, realpath, rename, unlink} from "node:fs/promises";
import {isAbsolute, join, resolve} from "node:path";
import {EvidenceEnvelopeCodec, MAX_RECORD, deletedRecord, fail, parts, type EvidenceRef, type SealedEvidence, type RestrictedEvidenceStore, type EvidenceKeyring} from "./restricted-evidence-core";
export type {EvidenceRef, SealedEvidence, RestrictedEvidenceStore, EvidenceKeyring} from "./restricted-evidence-core";

const uid = () => process.getuid?.();
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;

/** Linux only: root must be pre-provisioned, persistent, service-owned, mode 0700.
 * All ancestors must be trusted against replacement by other principals.
 * A hostile service UID/root or hostile mounted filesystem is outside this model.
 * Keyring is supplied out of band; retired keys may decrypt but never seal.
 */
export class LocalRestrictedEvidenceStore implements RestrictedEvidenceStore {
  private readonly root: string;
  private readonly codec: EvidenceEnvelopeCodec;
  get namespaceId() { return this.codec.namespaceId; }
  constructor(root: string, namespaceId: string, keyring: EvidenceKeyring) {
    if (process.platform !== "linux" || uid() === undefined || !isAbsolute(root) || resolve(root) !== root || root === "/") fail();
    this.root = root;
    this.codec = new EvidenceEnvelopeCodec(namespaceId, keyring);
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
    const reference = {...ref};
    const {record, metadata} = this.codec.seal(reference, bytes);
    const {dir, path} = await this.directory(reference, true);
    const tmp = await this.prepare(dir, record);
    try {
      // Atomic no-replace publication: a sealed object OR a tombstone wins.
      await link(tmp, path);
      await this.syncDir(dir);
    } finally { await unlink(tmp); }
    return metadata;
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
      const plain = this.codec.open(reference, raw.subarray(0, offset));
      try {
        // Reject a read whose inode was replaced before the final state check.
        const current = await lstat(path);
        if (current.dev !== s.dev || current.ino !== s.ino) fail();
        return plain;
      } catch (e) { plain.fill(0); throw e; }
    } finally { await h.close(); }
  }
  async tombstoneAbsent(ref: EvidenceRef): Promise<void> {
    const {dir, path} = await this.directory({...ref}, true);
    const tmp = await this.prepare(dir, deletedRecord());
    try { await link(tmp, path); await this.syncDir(dir); }
    finally { await unlink(tmp); }
  }
  async remove(ref: EvidenceRef): Promise<void> {
    const {dir, path} = await this.directory({...ref}, true);
    const tmp = await this.prepare(dir, deletedRecord());
    try {
      // Atomic replacement prevents future seal(), even for a never-sealed ID.
      await rename(tmp, path);
      await this.syncDir(dir);
    } finally { await unlink(tmp).catch(e => { if (code(e) !== "ENOENT") throw e; }); }
  }
}
