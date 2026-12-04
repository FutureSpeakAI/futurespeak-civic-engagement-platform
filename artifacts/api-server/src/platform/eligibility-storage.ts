import { isAbsolute, relative, resolve, sep } from "node:path";
import { assert, HttpError } from "./database";
import { root } from "./config";
import { assertEligibilityIntake } from "./eligibility-intake";
import { EvidenceStorageError, assertEvidenceKey, type EvidenceContext } from "./restricted-evidence/contracts";
import { EvidenceVault } from "./restricted-evidence/vault";
import { loadEvidenceKeyring } from "./restricted-evidence/keyring";

// Installed native data remains readable through its existing explicit config.
// Never fall back to native or general media after an independent backend fails.
export function evidenceBackend(): string {
  return process.env.EVIDENCE_STORAGE_BACKEND || (process.env.PRIVATE_OBJECT_DIR ? "replit" : "disabled");
}
function unavailable(): never { throw new HttpError(503, "Restricted evidence storage is unavailable. Intake remains closed; contact the operator."); }
function beneath(path: string, directory: string): boolean {
  const rel = relative(resolve(directory), resolve(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
async function vault(): Promise<EvidenceVault> {
  const backend = evidenceBackend();
  let store;
  if (backend === "local") {
    const directory = process.env.EVIDENCE_LOCAL_DIR || "";
    assert(isAbsolute(directory) && resolve(directory) === directory, 503, "Configure a dedicated absolute restricted evidence directory.");
    const forbidden = [root, process.env.MEDIA_DIR, process.env.BACKUP_DIR].filter(Boolean) as string[];
    assert(forbidden.every(d => !beneath(directory, d) && !beneath(d, directory)), 503, "Restricted evidence storage must be separate from source, media and backup directories.");
    const { LocalEvidenceObjectStore } = await import("./restricted-evidence/local-store");
    store = new LocalEvidenceObjectStore({ directory });
  } else if (backend === "s3") {
    const bucket = process.env.EVIDENCE_S3_BUCKET || "";
    assert(bucket && bucket !== process.env.S3_BUCKET, 503, "Configure a dedicated restricted evidence bucket, separate from general media.");
    assert(process.env.EVIDENCE_S3_ACCESS_KEY_ID && process.env.EVIDENCE_S3_SECRET_ACCESS_KEY, 503, "Restricted evidence requires explicit storage credentials.");
    const { S3EvidenceObjectStore } = await import("./restricted-evidence/s3-store");
    store = new S3EvidenceObjectStore({
      bucket, prefix: process.env.EVIDENCE_S3_PREFIX || "", endpoint: process.env.EVIDENCE_S3_ENDPOINT || "",
      region: process.env.EVIDENCE_S3_REGION || "", forcePathStyle: process.env.EVIDENCE_S3_FORCE_PATH_STYLE === "true",
      credentials: { accessKeyId: process.env.EVIDENCE_S3_ACCESS_KEY_ID!, secretAccessKey: process.env.EVIDENCE_S3_SECRET_ACCESS_KEY! },
    });
  } else return unavailable();
  const keyFile = process.env.EVIDENCE_KEYRING_FILE || "";
  if (keyFile) {
    const forbidden = [root, process.env.MEDIA_DIR, process.env.BACKUP_DIR, process.env.EVIDENCE_LOCAL_DIR].filter(Boolean) as string[];
    assert(forbidden.every(d => !beneath(keyFile, d)), 503, "Restricted evidence keys require separate protected storage.");
  }
  return new EvidenceVault(store, () => loadEvidenceKeyring(keyFile));
}
async function safe<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); }
  catch (error) {
    if (error instanceof EvidenceStorageError) {
      const status = error.code === "invalid" ? 400 : error.code === "conflict" ? 409 : ["expired", "deleted"].includes(error.code) ? 410 : 503;
      throw new HttpError(status, error.message);
    }
    throw error;
  }
}
async function legacy() { return (await import("./eligibility-storage-replit")).eligibilityStore; }
const nativeRecoveryBlocked = (): never => { throw new HttpError(503, "Native evidence recovery requires an audited encrypted migration. No plaintext evidence backup or restore was performed."); };

export const eligibilityStore = {
  async namespaceFingerprint(): Promise<string> {
    return safe(async () => evidenceBackend() === "replit" ? (await legacy()).namespaceFingerprint() : (await vault()).fingerprint);
  },
  async uploadUrl(key: string): Promise<string> {
    await assertEligibilityIntake();
    assertEvidenceKey(key);
    assert(key.endsWith("/incoming"), 400, "Invalid evidence upload purpose.");
    // Compatibility is read/delete only. Never generate a raw signed PUT.
    if (!["local", "s3"].includes(evidenceBackend())) return unavailable();
    await safe(vault);
    return `/api/eligibility/evidence/${key.split("/")[1]}/upload`;
  },
  async upload(context: EvidenceContext, data: Buffer) {
    await assertEligibilityIntake();
    return safe(async () => (await vault()).upload(context, data));
  },
  async seal(key: string, output: string, expectedSize: number, type: string, context: EvidenceContext) {
    await assertEligibilityIntake();
    assert(key === `eligibility/${context.sourceId}/incoming` && output === `eligibility/${context.sourceId}/sealed` &&
      expectedSize === context.expectedSize && type === context.contentType, 400, "Evidence declaration does not match the application.");
    return safe(async () => (await vault()).seal(context));
  },
  async read(key: string, context: EvidenceContext): Promise<Buffer> {
    return safe(async () => evidenceBackend() === "replit" ? (await legacy()).read(key) : (await vault()).read(key, context));
  },
  async remove(key: string): Promise<void> {
    return safe(async () => evidenceBackend() === "replit" ? (await legacy()).remove(key) : (await vault()).remove(key));
  },
  async exportSealed(key: string, context: EvidenceContext): Promise<Buffer> {
    if (evidenceBackend() === "replit") return nativeRecoveryBlocked();
    return safe(async () => (await vault()).exportSealed(key, context));
  },
  async verifyExportSealed(key: string, data: Buffer, context: EvidenceContext, sourceNamespace: string): Promise<void> {
    if (evidenceBackend() === "replit") return nativeRecoveryBlocked();
    return safe(async () => (await vault()).verifyExportSealed(key, data, context, sourceNamespace));
  },
  async restoreSealed(key: string, data: Buffer, context: EvidenceContext, sourceNamespace: string): Promise<void> {
    if (evidenceBackend() === "replit") return nativeRecoveryBlocked();
    return safe(async () => (await vault()).restoreSealed(key, data, context, sourceNamespace));
  },
};
