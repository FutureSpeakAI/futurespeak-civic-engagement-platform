/**
 * Offline, bounded-memory database/object backup. The trusted operator freezes
 * writers and supplies a separately held current checkpoint. All restored
 * output remains quarantined; these helpers never authorize activation.
 *
 * V2 uses independently authenticated, indexed frames and an authenticated
 * terminal record. Recovery authenticates the complete file before making any
 * destination writes, then authenticates every frame again while streaming it.
 * There are no plaintext temporary files and no unbounded database buffers.
 */
import {createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual} from "node:crypto";
import {constants, type BigIntStats} from "node:fs";
import {link, lstat, open, realpath, unlink, type FileHandle} from "node:fs/promises";
import {dirname, isAbsolute, join, resolve} from "node:path";
import type {PoolClient} from "pg";
import type {EvidenceRef, RestrictedEvidenceStore} from "./restricted-evidence-core";
import {protectedDirectory} from "./restricted-evidence-keyring";
import {checkpointPortableLedger} from "./restricted-evidence-ledger";
import {captureEvidence, restoreEvidence, verifyEvidenceLedger, type AuthenticatedLedger} from "./restricted-evidence-recovery";

const FORMAT = "fcep-bound-backup/v2";
const MAGIC = Buffer.from("FCEPDB02");
const HEADER_BYTES = MAGIC.length + 32;
const FRAME_OVERHEAD = 4 + 16;
export const DATABASE_BACKUP_CHUNK_BYTES = 1024 * 1024;
export const DEFAULT_DATABASE_BACKUP_LIMIT = 16 * 1024 * 1024 * 1024;
const MAX_DATABASE_BACKUP_LIMIT = 1024 * 1024 * 1024 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
function refuse(message: string): never { throw Error(message); }

type Payload = {
  format: typeof FORMAT;
  sourceDatabaseFingerprint: string;
  backupNamespace: string;
  snapshot: AuthenticatedLedger;
  chunkBytes: typeof DATABASE_BACKUP_CHUNK_BYTES;
  chunks: number;
  databaseBytes: number;
  databaseSha256: string;
  ciphertextBytes: number;
  ciphertextSha256: string;
};
export type BoundStreamBackupReceipt = Payload & {mac: string};
type VerifyOptions = {
  receipt: BoundStreamBackupReceipt;
  encryptedDatabasePath: string;
  current: AuthenticatedLedger;
  latestRevision: number;
  ledgerKey: Buffer;
  databaseKey: Buffer;
  backup: Pick<RestrictedEvidenceStore, "namespaceId">;
  maxDatabaseBytes?: number;
  signal?: AbortSignal;
};

function byteLimit(value = DEFAULT_DATABASE_BACKUP_LIMIT) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_DATABASE_BACKUP_LIMIT)
    refuse("Invalid database backup size limit");
  return value;
}
function keys(ledgerKey: Buffer, databaseKey: Buffer) {
  if (!Buffer.isBuffer(ledgerKey) || ledgerKey.length !== 32 || !Buffer.isBuffer(databaseKey) || databaseKey.length !== 32 ||
      timingSafeEqual(ledgerKey, databaseKey)) refuse("Independent backup and ledger keys required");
}
function canonical(p: Payload, ledgerKey: Buffer): Payload {
  const ledger = verifyEvidenceLedger(p.snapshot, ledgerKey);
  if (p.format !== FORMAT || !/^[a-f0-9]{32}$/.test(p.sourceDatabaseFingerprint) || !UUID.test(p.backupNamespace) || p.backupNamespace === ledger.namespaceId ||
      p.chunkBytes !== DATABASE_BACKUP_CHUNK_BYTES || !Number.isSafeInteger(p.databaseBytes) || p.databaseBytes < 1 ||
      p.databaseBytes > MAX_DATABASE_BACKUP_LIMIT || !Number.isSafeInteger(p.chunks) || p.chunks !== Math.ceil(p.databaseBytes / DATABASE_BACKUP_CHUNK_BYTES) ||
      !HASH.test(p.databaseSha256) || !HASH.test(p.ciphertextSha256) ||
      p.ciphertextBytes !== HEADER_BYTES + p.databaseBytes + (p.chunks + 1) * FRAME_OVERHEAD ||
      ledger.entries.some(e => e.ref.tenantId !== ledger.namespaceId)) refuse("Invalid streaming backup receipt");
  return {format: FORMAT, sourceDatabaseFingerprint: p.sourceDatabaseFingerprint, backupNamespace: p.backupNamespace, snapshot: {ledger, mac: p.snapshot.mac},
    chunkBytes: DATABASE_BACKUP_CHUNK_BYTES, chunks: p.chunks, databaseBytes: p.databaseBytes,
    databaseSha256: p.databaseSha256, ciphertextBytes: p.ciphertextBytes, ciphertextSha256: p.ciphertextSha256};
}
function mac(payload: Payload, key: Buffer) {
  return createHmac("sha256", key).update(FORMAT + "\0").update(JSON.stringify(canonical(payload, key))).digest();
}
function context(snapshot: AuthenticatedLedger, backupNamespace: string) {
  return [FORMAT, snapshot.ledger.namespaceId, snapshot.ledger.revision, snapshot.mac, backupNamespace];
}
function deriveKey(key: Buffer, salt: Buffer, snapshot: AuthenticatedLedger, backupNamespace: string, sourceDatabaseFingerprint: string) {
  return Buffer.from(hkdfSync("sha256", key, salt, Buffer.from(JSON.stringify([...context(snapshot, backupNamespace), sourceDatabaseFingerprint])), 32));
}
function frameAAD(snapshot: AuthenticatedLedger, backupNamespace: string, index: number, length: number,
                  terminal?: {bytes: number; sha256: string}) {
  return Buffer.from(JSON.stringify([...context(snapshot, backupNamespace), index, length,
    terminal ? ["end", terminal.bytes, terminal.sha256] : ["data"]]));
}
function nonce(index: number) {
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(index, 8);
  return iv;
}
function encryptFrame(plain: Buffer, key: Buffer, associated: Buffer, index: number) {
  const cipher = createCipheriv("aes-256-gcm", key, nonce(index));
  cipher.setAAD(associated);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(plain.length);
  return Buffer.concat([length, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}
function decryptFrame(encrypted: Buffer, key: Buffer, associated: Buffer, index: number) {
  const cipher = createDecipheriv("aes-256-gcm", key, nonce(index));
  cipher.setAAD(associated);
  cipher.setAuthTag(encrypted.subarray(encrypted.length - 16));
  const pending = cipher.update(encrypted.subarray(0, encrypted.length - 16));
  try {
    const final = cipher.final();
    if (final.length) { final.fill(0); refuse("Invalid database frame"); }
    return pending;
  } catch {
    pending.fill(0);
    refuse("Encrypted database frame authentication failed");
  }
}
async function parentFor(path: string) {
  if (!isAbsolute(path) || resolve(path) !== path) refuse("Protected database backup path required");
  return protectedDirectory(dirname(path));
}
async function syncDirectory(path: string) {
  const h = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await h.sync(); } finally { await h.close(); }
}
async function writeAll(h: FileHandle, data: Buffer) {
  let offset = 0;
  while (offset < data.length) {
    const {bytesWritten} = await h.write(data, offset, data.length - offset);
    if (!bytesWritten) refuse("Incomplete encrypted database write");
    offset += bytesWritten;
  }
}
async function readExact(h: FileHandle, length: number, position: number) {
  const raw = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const {bytesRead} = await h.read(raw, offset, length - offset, position + offset);
    if (!bytesRead) refuse("Incomplete encrypted database file");
    offset += bytesRead;
  }
  return raw;
}

/** The dump provider must use precisely the supplied pg_export_snapshot ID and
 * reject its stream on pg_dump failure, including nonzero exit after stdout
 * closes. Source and backup stores must be dedicated and independently keyed.
 * Capture never overwrites a file; failed object copies must be quarantined.
 */
export async function captureBoundBackupFile(options: {
  client: Pick<PoolClient, "query">;
  source: RestrictedEvidenceStore;
  backup: RestrictedEvidenceStore;
  ledgerKey: Buffer;
  databaseKey: Buffer;
  dump: (snapshotId: string) => AsyncIterable<Uint8Array> | Promise<AsyncIterable<Uint8Array>>;
  encryptedDatabasePath: string;
  maxDatabaseBytes?: number;
  expectedSourceDatabaseFingerprint?: string;
  /** Capture additional authenticated installation state using this same
   * repeatable-read snapshot. Failure prevents publication of the DB archive. */
  beforeCommit?: (receipt: BoundStreamBackupReceipt) => Promise<void>;
  signal?: AbortSignal;
}) {
  const {client, source, backup, ledgerKey, databaseKey, encryptedDatabasePath} = options;
  options.signal?.throwIfAborted();
  keys(ledgerKey, databaseKey);
  const limit = byteLimit(options.maxDatabaseBytes), dir = await parentFor(encryptedDatabasePath);
  if (!UUID.test(source.namespaceId) || !UUID.test(backup.namespaceId) || source.namespaceId === backup.namespaceId)
    refuse("Recovery requires distinct storage namespaces");
  if (options.expectedSourceDatabaseFingerprint !== undefined && !/^[a-f0-9]{32}$/.test(options.expectedSourceDatabaseFingerprint))
    refuse("Invalid expected source database identity");
  // Refuse a previously published target before starting the snapshot/copies.
  try { await lstat(encryptedDatabasePath); refuse("Database backup file already exists"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  const temp = join(dir, ".bound-backup-pending-" + randomBytes(16).toString("hex"));
  let handle: FileHandle | undefined, derived: Buffer | undefined, transaction = false;
  const chunk = Buffer.alloc(DATABASE_BACKUP_CHUNK_BYTES);
  try {
    handle = await open(temp, "wx", 0o600);
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    transaction = true;
    const snapshot = await checkpointPortableLedger(client, source.namespaceId, ledgerKey);
    if (snapshot.ledger.entries.some(e => e.ref.tenantId !== source.namespaceId)) refuse("Ledger tenant mismatch");
    const {rows: [r]} = await client.query("SELECT pg_export_snapshot() AS id,md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint");
    if (typeof r?.id !== "string" || !/^[0-9A-Fa-f-]{1,128}$/.test(r.id) || !/^[a-f0-9]{32}$/.test(r.fingerprint)) refuse("Invalid database snapshot identity");
    const sourceDatabaseFingerprint = r.fingerprint as string;
    if (options.expectedSourceDatabaseFingerprint !== undefined && sourceDatabaseFingerprint !== options.expectedSourceDatabaseFingerprint)
      refuse("Source database identity differs from the pinned capture target");
    const salt = randomBytes(32), header = Buffer.concat([MAGIC, salt]);
    derived = deriveKey(databaseKey, salt, snapshot, backup.namespaceId, sourceDatabaseFingerprint);
    const plaintextHash = createHash("sha256"), ciphertextHash = createHash("sha256");
    let databaseBytes = 0, ciphertextBytes = 0, buffered = 0, chunks = 0;
    const write = async (bytes: Buffer) => {
      options.signal?.throwIfAborted();
      await writeAll(handle!, bytes);
      ciphertextHash.update(bytes);
      ciphertextBytes += bytes.length;
    };
    const flush = async () => {
      const plain = chunk.subarray(0, buffered);
      plaintextHash.update(plain);
      await write(encryptFrame(plain, derived!, frameAAD(snapshot, backup.namespaceId, chunks, plain.length), chunks));
      chunks++;
      chunk.fill(0);
      buffered = 0;
    };
    await write(header);
    for await (const input of await options.dump(r.id)) {
      options.signal?.throwIfAborted();
      if (!(input instanceof Uint8Array)) refuse("Database dump must yield byte chunks");
      if (databaseBytes + input.byteLength > limit) refuse("Database exceeds configured backup size limit");
      databaseBytes += input.byteLength;
      let offset = 0;
      while (offset < input.byteLength) {
        const count = Math.min(input.byteLength - offset, chunk.length - buffered);
        chunk.set(input.subarray(offset, offset + count), buffered);
        buffered += count;
        offset += count;
        if (buffered === chunk.length) await flush();
      }
    }
    if (!databaseBytes) refuse("Database dump is empty");
    if (buffered) await flush();
    const databaseSha256 = plaintextHash.digest("hex");
    await write(encryptFrame(Buffer.alloc(0), derived, frameAAD(snapshot, backup.namespaceId, chunks, 0,
      {bytes: databaseBytes, sha256: databaseSha256}), chunks));
    await captureEvidence(snapshot, ledgerKey, source, backup);
    options.signal?.throwIfAborted();
    const payload = canonical({format: FORMAT, sourceDatabaseFingerprint, backupNamespace: backup.namespaceId, snapshot,
      chunkBytes: DATABASE_BACKUP_CHUNK_BYTES, chunks, databaseBytes, databaseSha256,
      ciphertextBytes, ciphertextSha256: ciphertextHash.digest("hex")}, ledgerKey);
    const receipt: BoundStreamBackupReceipt = {...payload, mac: mac(payload, ledgerKey).toString("hex")};
    await handle.chmod(0o400);
    await handle.sync();
    await handle.close();
    handle = undefined;
    if (options.beforeCommit) await options.beforeCommit(receipt);
    options.signal?.throwIfAborted();
    await client.query("COMMIT");
    transaction = false;
    // A concurrent publication wins; never replace it. Receipt persistence is
    // the caller's separate atomic step before this backup is considered usable.
    options.signal?.throwIfAborted();
    await link(temp, encryptedDatabasePath);
    await unlink(temp);
    await syncDirectory(dir);
    options.signal?.throwIfAborted();
    return {receipt, encryptedDatabasePath};
  } catch (error) {
    if (transaction) await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    chunk.fill(0);
    derived?.fill(0);
    await handle?.close();
    await unlink(temp).catch(e => { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; });
  }
}

function verifyReceipt(options: VerifyOptions) {
  const {ledgerKey, databaseKey, receipt, current, latestRevision, backup} = options;
  keys(ledgerKey, databaseKey);
  const p = canonical(receipt, ledgerKey);
  if (!HASH.test(receipt.mac) || !timingSafeEqual(Buffer.from(receipt.mac, "hex"), mac(p, ledgerKey)))
    refuse("Bound backup authentication failed");
  const latest = verifyEvidenceLedger(current, ledgerKey);
  if (!Number.isSafeInteger(latestRevision) || latest.revision !== latestRevision ||
      current.mac !== p.snapshot.mac || JSON.stringify(latest) !== JSON.stringify(p.snapshot.ledger))
    refuse("Whole database recovery refuses a stale or conflicting evidence checkpoint");
  if (backup.namespaceId !== p.backupNamespace) refuse("Backup namespace mismatch");
  if (p.databaseBytes > byteLimit(options.maxDatabaseBytes)) refuse("Database exceeds configured backup size limit");
  return p;
}
function validFile(s: BigIntStats, bytes: number) {
  return s.isFile() && s.nlink === 1n && s.uid === BigInt(process.getuid!()) &&
    [0o400n, 0o600n].includes(s.mode & 0o777n) && s.size === BigInt(bytes);
}
async function assertStable(handle: FileHandle, path: string, original: BigIntStats) {
  const [current, named] = await Promise.all([handle.stat({bigint: true}), lstat(path, {bigint: true})]);
  for (const s of [current, named]) {
    if (!validFile(s, Number(original.size)) || s.dev !== original.dev || s.ino !== original.ino ||
        s.mtimeNs !== original.mtimeNs || s.ctimeNs !== original.ctimeNs)
      refuse("Encrypted database file changed during recovery");
  }
}
async function* plaintextFrames(handle: FileHandle, p: Payload, derived: Buffer, header: Buffer, signal?: AbortSignal): AsyncGenerator<Buffer> {
  const ciphertextHash = createHash("sha256").update(header), plaintextHash = createHash("sha256");
  let position = HEADER_BYTES, databaseBytes = 0;
  for (let index = 0; index <= p.chunks; index++) {
    signal?.throwIfAborted();
    const terminal = index === p.chunks;
    const expected = terminal ? 0 : Math.min(DATABASE_BACKUP_CHUNK_BYTES, p.databaseBytes - databaseBytes);
    const length = await readExact(handle, 4, position);
    if (length.readUInt32BE(0) !== expected) refuse("Invalid encrypted database frame length");
    position += 4;
    const frame = await readExact(handle, expected + 16, position);
    position += frame.length;
    ciphertextHash.update(length).update(frame);
    const plain = decryptFrame(frame, derived, frameAAD(p.snapshot, p.backupNamespace, index, expected,
      terminal ? {bytes: p.databaseBytes, sha256: p.databaseSha256} : undefined), index);
    if (signal?.aborted) { plain.fill(0); signal.throwIfAborted(); }
    if (terminal) { plain.fill(0); continue; }
    plaintextHash.update(plain);
    databaseBytes += plain.length;
    // Ownership passes to the consumer. Do not zero a buffer after yielding:
    // downstream streams can retain it until their write has actually drained.
    yield plain;
  }
  const extra = Buffer.alloc(1), end = await handle.read(extra, 0, 1, position);
  signal?.throwIfAborted();
  if (end.bytesRead || position !== p.ciphertextBytes || databaseBytes !== p.databaseBytes ||
      plaintextHash.digest("hex") !== p.databaseSha256 || ciphertextHash.digest("hex") !== p.ciphertextSha256)
    refuse("Encrypted database snapshot checksum mismatch");
}
async function withVerifiedFile<T>(options: VerifyOptions, work: (handle: FileHandle, p: Payload, derived: Buffer,
    header: Buffer, original: BigIntStats) => Promise<T>) {
  options.signal?.throwIfAborted();
  const p = verifyReceipt(options), path = options.encryptedDatabasePath;
  await parentFor(path);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let derived: Buffer | undefined;
  try {
    const original = await handle.stat({bigint: true});
    if (!validFile(original, p.ciphertextBytes) || await realpath(path) !== path)
      refuse("Protected encrypted database file unavailable or invalid");
    const header = await readExact(handle, HEADER_BYTES, 0);
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) refuse("Invalid encrypted database header");
    derived = deriveKey(options.databaseKey, header.subarray(MAGIC.length), p.snapshot, p.backupNamespace, p.sourceDatabaseFingerprint);
    // Full cryptographic preflight, including the last authentication tag,
    // terminal record and both receipt hashes, before any destination changes.
    for await (const plain of plaintextFrames(handle, p, derived, header, options.signal)) plain.fill(0);
    await assertStable(handle, path, original);
    options.signal?.throwIfAborted();
    return await work(handle, p, derived, header, original);
  } finally {
    derived?.fill(0);
    await handle.close();
  }
}
export async function verifyBoundBackupFile(options: VerifyOptions) {
  return withVerifiedFile(options, async (_handle, p) => ({revision: p.snapshot.ledger.revision,
    databaseBytes: p.databaseBytes, databaseSha256: p.databaseSha256, ciphertextBytes: p.ciphertextBytes}));
}
/** restoreDatabase must await successful completion of its real restore
 * process and consume the entire iterable. An exception, early return, changed
 * file, or partial object/DB restoration leaves all output quarantined. Use a
 * new empty destination on retry; rebind all metadata before considering any
 * later activation. The live installation's UID/root and filesystem are trusted.
 */
export async function restoreBoundBackupFile(options: VerifyOptions & {
  backup: RestrictedEvidenceStore;
  target: RestrictedEvidenceStore;
  targetDatabaseFingerprint: string;
  restoreDatabase: (bytes: AsyncIterable<Buffer>) => Promise<void>;
}) {
  if (!UUID.test(options.target.namespaceId) ||
      [options.backup.namespaceId, options.receipt.snapshot.ledger.namespaceId].includes(options.target.namespaceId))
    refuse("Recovery requires distinct storage namespaces");
  return withVerifiedFile(options, async (handle, p, derived, header, original) => {
    if (!/^[a-f0-9]{32}$/.test(options.targetDatabaseFingerprint) || options.targetDatabaseFingerprint === p.sourceDatabaseFingerprint)
      refuse("Recovery requires a pinned database distinct from the source");
    const target = options.target, rebind = (ref: EvidenceRef) => ({...ref, tenantId: target.namespaceId});
    const mapped: RestrictedEvidenceStore = {namespaceId: target.namespaceId,
      seal: (r, b) => target.seal(rebind(r), b), read: r => target.read(rebind(r)),
      remove: r => target.remove(rebind(r)), tombstoneAbsent: r => target.tombstoneAbsent(rebind(r))};
    const result = await restoreEvidence({snapshot: p.snapshot, current: p.snapshot,
      latestRevision: p.snapshot.ledger.revision, ledgerKey: options.ledgerKey, backup: options.backup, target: mapped});
    await assertStable(handle, options.encryptedDatabasePath, original);
    options.signal?.throwIfAborted();
    let consumed = false;
    const bytes = (async function* () {
      yield* plaintextFrames(handle, p, derived, header, options.signal);
      consumed = true;
    })();
    try { await options.restoreDatabase(bytes); }
    finally { await bytes.return(undefined); }
    if (!consumed) refuse("Database restore did not consume the complete authenticated snapshot");
    await assertStable(handle, options.encryptedDatabasePath, original);
    options.signal?.throwIfAborted();
    return {...result, targetNamespace: target.namespaceId, activationAllowed: false as const};
  });
}
