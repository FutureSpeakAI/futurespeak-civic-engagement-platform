import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { EvidenceStorageError, type EvidenceKeyring } from "./contracts";

export const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const unavailable = () => new EvidenceStorageError("key-unavailable", "Restricted evidence recovery keys are unavailable or invalid.");

export function parseEvidenceKeyring(text: string): EvidenceKeyring {
  try {
    if (Buffer.byteLength(text) > 32768) throw unavailable();
    const value = JSON.parse(text);
    if (!value || value.version !== 1 || !KEY_ID.test(value.activeKeyId) ||
        !value.keys || typeof value.keys !== "object" || Array.isArray(value.keys) ||
        Object.keys(value).some(k => !["version", "activeKeyId", "keys", "revokedKeyIds"].includes(k))) throw unavailable();
    const entries = Object.entries(value.keys);
    if (!entries.length || entries.length > 64) throw unavailable();
    const keys = new Map<string, Buffer>();
    for (const [id, encoded] of entries) {
      if (!KEY_ID.test(id) || typeof encoded !== "string") throw unavailable();
      const bytes = Buffer.from(encoded, "base64");
      if (bytes.length !== 32 || bytes.toString("base64") !== encoded) throw unavailable();
      keys.set(id, bytes);
    }
    const revoked = value.revokedKeyIds ?? [];
    if (!Array.isArray(revoked) || revoked.some(id => typeof id !== "string" || !KEY_ID.test(id))) throw unavailable();
    const revokedKeyIds = new Set<string>(revoked);
    if (!keys.has(value.activeKeyId) || revokedKeyIds.has(value.activeKeyId)) throw unavailable();
    return { activeKeyId: value.activeKeyId, keys, revokedKeyIds };
  } catch { throw unavailable(); }
}

/** Reload for each operation so a revoked key is not retained in a stale cache. */
export async function loadEvidenceKeyring(path: string): Promise<EvidenceKeyring> {
  let handle;
  try {
    if (!isAbsolute(path) || resolve(path) !== path || await realpath(path) !== path) throw unavailable();
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0 || info.size > 32768) throw unavailable();
    const buffer = Buffer.alloc(32769);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 32768) throw unavailable();
    return parseEvidenceKeyring(buffer.subarray(0, bytesRead).toString("utf8"));
  } catch { throw unavailable(); }
  finally { await handle?.close(); }
}
