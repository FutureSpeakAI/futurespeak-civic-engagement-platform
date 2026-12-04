/** Restricted bytes only. These adapters are never mounted as general media. */
export const MAX_EVIDENCE_BYTES = 3 * 1024 * 1024;
export const MAX_ENVELOPE_BYTES = 5 * 1024 * 1024;
export const EVIDENCE_KEY_PATTERN = /^eligibility\/([a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\/(incoming|sealed|tombstone)$/;

export type EvidenceErrorCode = "unavailable" | "invalid" | "conflict" | "integrity" | "expired" | "deleted" | "key-unavailable";
export class EvidenceStorageError extends Error {
  constructor(public readonly code: EvidenceErrorCode, message: string) {
    super(message);
    this.name = "EvidenceStorageError";
  }
}

export function assertEvidenceKey(key: string): void {
  if (!EVIDENCE_KEY_PATTERN.test(key)) throw new EvidenceStorageError("invalid", "Invalid restricted evidence object identity.");
}

/**
 * Low-level ciphertext transport. Application authorization is mandatory before
 * using the vault; this transport confers no user or reviewer permission.
 * putIfAbsent MUST be atomic, including across processes. No overwrite fallback.
 * Errors must not contain provider URLs, credentials, or evidence contents.
 */
export interface EvidenceObjectStore {
  readonly fingerprint: string;
  get(key: string): Promise<Buffer | null>;
  putIfAbsent(key: string, bytes: Buffer): Promise<boolean>;
  delete(key: string): Promise<void>;
  /** Bounded, complete enumeration for protected deletion-ledger export. */
  list(): Promise<string[]>;
}

export type EvidenceContentType = "image/png" | "image/jpeg" | "image/webp";
/** Reconstructed from locked application/source rows, never from client claims. */
export interface EvidenceContext {
  sourceId: string;
  applicationId: string;
  subjectId: string;
  contentType: EvidenceContentType;
  expectedSize: number;
  expiresAt: string;
}

/** Keys come from protected operator configuration, independently of backups. */
export interface EvidenceKeyring {
  activeKeyId: string;
  keys: ReadonlyMap<string, Buffer>;
  revokedKeyIds: ReadonlySet<string>;
}

export interface EvidenceReceipt {
  sha256: string;
  bytes: number;
  keyId: string;
}

export function evidenceContextFromRow(row: {
  id: string; application_id: string; user_id: string; content_type: string;
  size: number; expires_at: string | Date;
}): EvidenceContext {
  return {
    sourceId: row.id, applicationId: row.application_id, subjectId: row.user_id,
    contentType: row.content_type as EvidenceContentType,
    expectedSize: row.size, expiresAt: new Date(row.expires_at).toISOString(),
  };
}
