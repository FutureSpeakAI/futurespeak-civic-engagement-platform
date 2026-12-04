/**
 * Backup validation only. These pure helpers cannot open intake, authorize a
 * person, restore an object, or attest that an old backup has a current deletion
 * ledger. Application recovery deliberately quarantines its evidence records.
 */
import {createHash} from "node:crypto";
import {
  EvidenceStorageError, MAX_ENVELOPE_BYTES, MAX_EVIDENCE_BYTES,
  assertEvidenceKey, evidenceContextFromRow, type EvidenceContext,
} from "./contracts";

export const ENCRYPTED_BACKUP_FORMAT = "futurespeak-private-backup-2";
export const EVIDENCE_BACKUP_ENCODING = "authenticated-envelope-v1";

export interface EvidenceBackupItem {
  id: string;
  object_key: string;
  content_type: string;
  expires_at: string;
  context: EvidenceContext;
  file: string;
  sha256: string;
  bytes: number;
}
export interface EvidenceRecoveryPlan {
  capturedAt: string;
  sourceNamespace: string | null;
  items: EvidenceBackupItem[];
}
export interface EvidenceRecoveryRow {
  id: string;
  application_id: string;
  user_id: string;
  object_key: string | null;
  content_type: string;
  size: number;
  expires_at: Date | string;
  state: string;
}

function checked(condition: unknown, message: string): asserts condition {
  if (!condition) throw new EvidenceStorageError("invalid", message);
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const canonicalDate = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const identity = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f]/.test(value);

function parseContext(value: unknown): EvidenceContext {
  checked(isRecord(value), "Private evidence backup has invalid authorization metadata.");
  const fields = ["sourceId", "applicationId", "subjectId", "contentType", "expectedSize", "expiresAt"];
  checked(Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key)),
    "Private evidence backup has unexpected authorization metadata.");
  checked(identity(value.sourceId) && identity(value.applicationId) && identity(value.subjectId),
    "Private evidence backup has invalid case identities.");
  checked(typeof value.contentType === "string" && ["image/png", "image/jpeg", "image/webp"].includes(value.contentType),
    "Private evidence backup has an unsupported content type.");
  checked(Number.isSafeInteger(value.expectedSize) && Number(value.expectedSize) > 0 && Number(value.expectedSize) <= MAX_EVIDENCE_BYTES,
    "Private evidence backup has an invalid declared size.");
  checked(canonicalDate(value.expiresAt), "Private evidence backup has an invalid expiry.");
  return value as unknown as EvidenceContext;
}

export function parseEvidenceRecoveryManifest(value: unknown): EvidenceRecoveryPlan {
  checked(isRecord(value), "Invalid backup manifest.");
  checked(value.format === ENCRYPTED_BACKUP_FORMAT || value.format === "futurespeak-private-backup-1", "Unsupported backup format.");
  checked(canonicalDate(value.createdAt), "Backup capture time is invalid.");
  const rawItems = value.eligibilitySources ?? [];
  checked(Array.isArray(rawItems) && rawItems.length <= 100000, "Invalid private evidence inventory.");
  // Old bundles contain plaintext evidence. Never pass those bytes to the new
  // encrypted restore path or silently call them encrypted/recoverable.
  checked(value.format !== "futurespeak-private-backup-1" || rawItems.length === 0,
    "Legacy backups containing private evidence need an audited offline migration; plaintext evidence restore is unavailable.");
  checked(value.format !== ENCRYPTED_BACKUP_FORMAT || value.eligibilityEncoding === EVIDENCE_BACKUP_ENCODING,
    "Private evidence backup encryption format is missing or unsupported.");
  const sourceNamespace = value.eligibilityNamespaceFingerprint ?? null;
  checked(rawItems.length === 0 || sourceNamespace !== null, "Private evidence backup has no valid source namespace.");
  checked(sourceNamespace === null || typeof sourceNamespace === "string" && /^[a-f0-9]{64}$/.test(sourceNamespace),
    "Private evidence backup has no valid source namespace.");
  const ids = new Set<string>();
  const items = rawItems.map((raw: unknown): EvidenceBackupItem => {
    checked(isRecord(raw), "Invalid private evidence backup item.");
    const context = parseContext(raw.context);
    checked(typeof raw.object_key === "string", "Private evidence backup has no object identity.");
    assertEvidenceKey(raw.object_key);
    checked(raw.id === context.sourceId && raw.object_key === `eligibility/${context.sourceId}/sealed` && raw.file === `${context.sourceId}.bin`,
      "Private evidence object, file, and case identities do not agree.");
    checked(!ids.has(context.sourceId), "Duplicate private evidence backup identity.");
    ids.add(context.sourceId);
    checked(raw.content_type === context.contentType && raw.expires_at === context.expiresAt,
      "Private evidence backup metadata does not agree with its authenticated context.");
    checked(typeof raw.sha256 === "string" && /^[a-f0-9]{64}$/.test(raw.sha256), "Private evidence checksum is invalid.");
    checked(Number.isSafeInteger(raw.bytes) && Number(raw.bytes) > 0 && Number(raw.bytes) <= MAX_ENVELOPE_BYTES,
      "Encrypted private evidence exceeds the backup size limit.");
    return {id: context.sourceId, object_key: raw.object_key, content_type: context.contentType,
      expires_at: context.expiresAt, context, file: `${context.sourceId}.bin`, sha256: raw.sha256, bytes: Number(raw.bytes)};
  });
  return {capturedAt: value.createdAt, sourceNamespace: sourceNamespace as string | null, items};
}

/** A checksum is necessary but not authentication: the vault must also verify. */
export function verifyEvidenceBackupBytes(item: EvidenceBackupItem, bytes: Buffer): void {
  if (bytes.length === 0 || bytes.length > MAX_ENVELOPE_BYTES || bytes.length !== item.bytes ||
      createHash("sha256").update(bytes).digest("hex") !== item.sha256) {
    throw new EvidenceStorageError("integrity", "Encrypted private evidence backup checksum verification failed.");
  }
}

const contextIdentity = (context: EvidenceContext) => JSON.stringify([
  context.sourceId, context.applicationId, context.subjectId, context.contentType,
  context.expectedSize, context.expiresAt,
]);

/** Check the restored snapshot before accepting even a quarantined inventory. */
export function verifyEvidenceRecoveryReferences(plan: EvidenceRecoveryPlan, rows: EvidenceRecoveryRow[]): void {
  const byId = new Map(rows.map(row => [row.id, row]));
  checked(byId.size === rows.length, "Restored private evidence contains duplicate identities.");
  const included = new Set(plan.items.map(item => item.id));
  for (const item of plan.items) {
    const row = byId.get(item.id);
    checked(row && row.state === "ready" && row.object_key === item.object_key,
      "Encrypted private evidence inventory does not match the database snapshot.");
    checked(contextIdentity(evidenceContextFromRow(row)) === contextIdentity(item.context),
      "Private evidence authorization metadata does not match the database snapshot.");
  }
  for (const row of rows) {
    checked(["pending", "ready", "deleted"].includes(row.state), "Restored private evidence has an unknown lifecycle state.");
    const expiry = new Date(row.expires_at).getTime();
    checked(Number.isFinite(expiry), "Restored private evidence has an invalid expiry.");
    if (row.state === "ready" && expiry > Date.parse(plan.capturedAt)) {
      checked(included.has(row.id), "Backup lacks sealed private evidence from its database snapshot; recovery cannot be verified.");
    }
  }
}

/** No old backup alone proves that a later withdrawal/deletion did not occur. */
export function evidenceRecoveryDisposition(plan: EvidenceRecoveryPlan, rows: EvidenceRecoveryRow[]) {
  const quarantined = plan.items.length > 0 || rows.some(row => row.state !== "deleted");
  return {
    status: quarantined ? "needs_review" : "verified",
    coreVerified: true,
    evidenceRecovery: quarantined ? "quarantined" : "not-applicable",
    activeEvidenceRestored: 0,
    encryptedBackupObjectsRetained: plan.items.length,
    deletionLedgerReconciled: false,
    requiresFreshEvidenceReview: quarantined,
  } as const;
}
