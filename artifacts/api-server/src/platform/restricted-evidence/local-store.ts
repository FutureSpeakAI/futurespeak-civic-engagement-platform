import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, link, unlink, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, join, normalize, parse, relative, sep } from "node:path";
import {
  assertEvidenceKey, EVIDENCE_KEY_PATTERN, EvidenceStorageError,
  MAX_ENVELOPE_BYTES, type EvidenceObjectStore,
} from "./contracts";

const unavailable = () => new EvidenceStorageError("unavailable", "The private evidence filesystem is unavailable or its permissions are unsafe.");
const temporaryName = /^\.pending-[a-f0-9-]{36}$/;
const staleTemporaryMilliseconds = 24 * 60 * 60 * 1000;
function code(error: unknown): string | undefined { return (error as NodeJS.ErrnoException)?.code; }
function safeError(error: unknown): never {
  if (error instanceof EvidenceStorageError) throw error;
  throw unavailable();
}

export interface LocalEvidenceStoreOptions {
  /** Dedicated persistent directory, outside the web root and general media. */
  directory: string;
  /** Enumeration refuses to truncate when this bound is exceeded. */
  maxObjects?: number;
}

/**
 * Linux reference adapter. Files are ciphertext; this is not an authorization
 * service. The service account and its private directory must be trusted.
 * Atomic hard-link publication exposes only fully written, fsynced bytes.
 */
export class LocalEvidenceObjectStore implements EvidenceObjectStore {
  readonly fingerprint: string;
  private readonly directory: string;
  private readonly maxObjects: number;

  constructor(options: LocalEvidenceStoreOptions) {
    if (typeof options.directory !== "string" || !isAbsolute(options.directory) || normalize(options.directory) !== options.directory ||
        options.directory === parse(options.directory).root || typeof process.getuid !== "function") throw unavailable();
    this.directory = options.directory;
    this.maxObjects = options.maxObjects ?? 100_000;
    if (!Number.isSafeInteger(this.maxObjects) || this.maxObjects < 1 || this.maxObjects > 1_000_000) throw unavailable();
    this.fingerprint = createHash("sha256").update(`restricted-evidence:local:v1\0${this.directory}`).digest("hex");
  }

  private async checkDirectory(path: string, privateDirectory: boolean): Promise<void> {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw unavailable();
    if (privateDirectory && (info.uid !== process.getuid!() || (info.mode & 0o777) !== 0o700)) throw unavailable();
    // A writable non-sticky ancestor permits another account to substitute the
    // private root. Standard /tmp is permitted because it has the sticky bit.
    if (!privateDirectory && (info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0) throw unavailable();
  }

  private async root(): Promise<void> {
    // Walk before creating: recursive mkdir alone can follow a parent symlink.
    let current = parse(this.directory).root;
    await this.checkDirectory(current, false);
    for (const part of relative(current, this.directory).split(sep)) {
      current = join(current, part);
      try { await this.checkDirectory(current, current === this.directory); }
      catch (error) {
        if (code(error) !== "ENOENT") throw error;
        try { await mkdir(current, { mode: 0o700 }); }
        catch (created) { if (code(created) !== "EEXIST") throw created; }
        await this.checkDirectory(current, current === this.directory);
      }
    }
    if (await realpath(this.directory) !== this.directory) throw unavailable();
  }

  private async keyPath(key: string, create: boolean): Promise<string | null> {
    assertEvidenceKey(key);
    await this.root();
    let current = this.directory;
    for (const part of key.split("/").slice(0, -1)) {
      current = join(current, part);
      try { await this.checkDirectory(current, true); }
      catch (error) {
        if (code(error) !== "ENOENT") throw error;
        if (!create) return null;
        try { await mkdir(current, { mode: 0o700 }); }
        catch (created) { if (code(created) !== "EEXIST") throw created; }
        await this.checkDirectory(current, true);
      }
    }
    if (await realpath(current) !== current) throw unavailable();
    return join(this.directory, key);
  }

  private async safeFile(path: string, bounded = true): Promise<FileHandle> {
    // NONBLOCK prevents a substituted FIFO from hanging before fstat rejects it.
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== process.getuid!() || (info.mode & 0o777) !== 0o600 ||
          bounded && (info.size < 1 || info.size > MAX_ENVELOPE_BYTES)) throw unavailable();
      return file;
    } catch (error) { await file.close(); throw error; }
  }

  private async syncDirectory(path: string): Promise<void> {
    const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await handle.sync(); } finally { await handle.close(); }
  }

  async get(key: string): Promise<Buffer | null> {
    assertEvidenceKey(key);
    try {
      const path = await this.keyPath(key, false);
      if (!path) return null;
      let file: FileHandle;
      try { file = await this.safeFile(path); }
      catch (error) { if (code(error) === "ENOENT") return null; throw error; }
      try {
        const chunks: Buffer[] = []; let total = 0;
        while (true) {
          const chunk = Buffer.allocUnsafe(64 * 1024);
          const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
          if (bytesRead === 0) break;
          total += bytesRead;
          if (total > MAX_ENVELOPE_BYTES) throw unavailable();
          chunks.push(chunk.subarray(0, bytesRead));
        }
        if (total < 1 || total !== (await file.stat()).size) throw unavailable();
        return Buffer.concat(chunks, total);
      } finally { await file.close(); }
    } catch (error) { return safeError(error); }
  }

  async putIfAbsent(key: string, bytes: Buffer): Promise<boolean> {
    assertEvidenceKey(key);
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_ENVELOPE_BYTES)
      throw new EvidenceStorageError("invalid", "Invalid encrypted evidence size.");
    let temporary: string | undefined;
    try {
      const path = (await this.keyPath(key, true))!;
      const parent = join(path, "..");
      temporary = join(parent, `.pending-${randomUUID()}`);
      const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
      try { await link(temporary, path); }
      catch (error) {
        if (code(error) !== "EEXIST") throw error;
        // Existing symlinks/directories/unsafe files do not count as a valid
        // idempotent conflict. Never read through them or replace them.
        const existing = await this.safeFile(path);
        await existing.close();
        return false;
      }
      await unlink(temporary); temporary = undefined;
      await this.syncDirectory(parent);
      return true;
    } catch (error) { return safeError(error); }
    finally {
      if (temporary) {
        try { await unlink(temporary); }
        catch (error) { if (code(error) !== "ENOENT") safeError(error); }
      }
    }
  }

  async delete(key: string): Promise<void> {
    assertEvidenceKey(key);
    try {
      const path = await this.keyPath(key, false);
      if (!path) return;
      let file: FileHandle;
      try { file = await this.safeFile(path, false); }
      catch (error) { if (code(error) === "ENOENT") return; throw error; }
      await file.close();
      try { await unlink(path); }
      catch (error) { if (code(error) === "ENOENT") return; throw error; }
      await this.syncDirectory(join(path, ".."));
    } catch (error) { safeError(error); }
  }

  async list(): Promise<string[]> {
    try {
      await this.root();
      const keys: string[] = [];
      for await (const entry of await opendir(this.directory)) {
        if (entry.name !== "eligibility") throw unavailable();
      }
      const namespace = join(this.directory, "eligibility");
      try { await this.checkDirectory(namespace, true); }
      catch (error) { if (code(error) === "ENOENT") return keys; throw error; }
      let directories = 0;
      for await (const entry of await opendir(namespace)) {
        if (++directories > this.maxObjects || !EVIDENCE_KEY_PATTERN.test(`eligibility/${entry.name}/sealed`)) throw unavailable();
        const parent = join(namespace, entry.name);
        await this.checkDirectory(parent, true);
        for await (const object of await opendir(parent)) {
          const path = join(parent, object.name);
          if (temporaryName.test(object.name)) {
            const info = await lstat(path);
            if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid!() || (info.mode & 0o777) !== 0o600) throw unavailable();
            // Failed operations clean their temporary files immediately. This
            // conservative sweep also removes ciphertext from crashed writers.
            if (Date.now() - info.mtimeMs > staleTemporaryMilliseconds) {
              try { await unlink(path); }
              catch (error) { if (code(error) !== "ENOENT") throw error; }
              await this.syncDirectory(parent);
            }
            continue;
          }
          const key = `eligibility/${entry.name}/${object.name}`;
          assertEvidenceKey(key);
          const file = await this.safeFile(path, false); await file.close();
          if (keys.length >= this.maxObjects) throw new EvidenceStorageError("unavailable", "Private evidence enumeration exceeds its configured safety bound.");
          keys.push(key);
        }
      }
      return keys.sort();
    } catch (error) { return safeError(error); }
  }
}
