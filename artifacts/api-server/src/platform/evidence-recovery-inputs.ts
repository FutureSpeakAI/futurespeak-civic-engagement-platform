/** Protected local operator inputs. No application configuration or DB imports. */
import {constants} from "node:fs";
import {randomBytes} from "node:crypto";
import {link, lstat, mkdir, open, realpath, unlink} from "node:fs/promises";
import {dirname, isAbsolute, join, resolve, sep} from "node:path";
import {z} from "zod";
import {protectedDirectory} from "./restricted-evidence-keyring";

export const MAX_CHECKPOINT_FILE_BYTES = 8 * 1024 * 1024;
const MAX_PLAN_BYTES = 64 * 1024;
const uuid = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const path = z.string().min(2).max(4096).refine(p => isAbsolute(p) && resolve(p) === p && p !== "/" && !/[\x00-\x1f\x7f]/.test(p));
const namespace = z.object({root: path, namespaceId: uuid, keyringFile: path}).strict();
const maxDatabaseBytes = z.number().int().min(1).max(1024 ** 4).optional();
const maxStateBytes = z.number().int().min(1).max(1024 ** 4).optional();
export const capturePlanSchema = z.object({
  format: z.literal("fcep-offline-capture/v1"),
  backend: z.literal("local"),
  source: namespace,
  backup: namespace,
  bundleDirectory: path,
  connectionFile: path,
  ledgerKeyFile: path,
  databaseKeyFile: path,
  pgDumpExecutable: path,
  expectedSourceDatabaseFingerprint: z.string().regex(/^[a-f0-9]{32}$/),
  stoppedServicesAcknowledgment: z.literal("SOURCE WEB AND WORKERS ARE STOPPED"),
  excludedRoots: z.array(path).min(1).max(16),
  maxDatabaseBytes,
  maxDumpSeconds: z.number().int().min(1).max(86400).default(3600),
}).strict();
const installationCapture = z.object({mediaRoot: path, privateRoot: path, bundleDirectory: path, filesKeyFile: path}).strict();
export const captureInstallationPlanSchema = capturePlanSchema.extend({
  format: z.literal("fcep-offline-installation-capture/v1"), installation: installationCapture, maxStateBytes,
}).strict();
export const checkpointInstallationPlanSchema = z.object({
  format: z.literal("fcep-offline-installation-checkpoint/v1"), backend: z.literal("local"),
  sourceNamespace: uuid, connectionFile: path, expectedSourceDatabaseFingerprint: z.string().regex(/^[a-f0-9]{32}$/),
  ledgerKeyFile: path, mediaRoot: path, privateRoot: path, outputFile: path,
  stoppedServicesAcknowledgment: z.literal("SOURCE WEB AND WORKERS ARE STOPPED"),
  custodyAcknowledgment: z.literal("CHECKPOINT IS RETAINED IN INDEPENDENT AUTHORITATIVE STORAGE"), maxStateBytes,
}).strict();
export const verifyPlanSchema = z.object({
  format: z.literal("fcep-offline-database-verification/v1"),
  backend: z.literal("local"),
  bundleDirectory: path,
  currentCheckpointFile: path,
  currentRevision: count.min(1),
  expectedSourceNamespace: uuid,
  expectedBackupNamespace: uuid,
  ledgerKeyFile: path,
  databaseKeyFile: path,
  custodyAcknowledgment: z.literal("CHECKPOINT AND REVISION COME FROM INDEPENDENT AUTHORITATIVE STATE"),
  maxDatabaseBytes,
}).strict();
const applicationOrigin = z.string().max(2048).refine(value => {
  try {
    const url = new URL(value);
    return url.origin === value && !url.username && !url.password &&
      (url.protocol === "https:" || url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  } catch { return false; }
});
export const restorePlanSchema = verifyPlanSchema.extend({
  format: z.literal("fcep-offline-restore/v1"),
  backup: namespace,
  target: namespace,
  targetConnectionFile: path,
  expectedTargetDatabaseFingerprint: z.string().regex(/^[a-f0-9]{32}$/),
  authenticationKeyFile: path,
  pgRestoreExecutable: path,
  receiptDirectory: path,
  appUrl: applicationOrigin,
  stoppedServicesAcknowledgment: z.literal("SOURCE AND TARGET WEB AND WORKERS ARE STOPPED"),
  maxRestoreSeconds: z.number().int().min(1).max(86400).default(3600),
  installation: z.object({bundleDirectory: path, filesKeyFile: path, mediaRoot: path, privateRoot: path}).strict(),
  maxStateBytes,
}).strict();
export type CapturePlan = z.infer<typeof capturePlanSchema>;
export type CaptureInstallationPlan = z.infer<typeof captureInstallationPlanSchema>;
export type CheckpointInstallationPlan = z.infer<typeof checkpointInstallationPlanSchema>;
export type VerifyPlan = z.infer<typeof verifyPlanSchema>;
export type RestorePlan = z.infer<typeof restorePlanSchema>;
export type RecoveryPhase = "inputs" | "source-connection" | "snapshot-capture" | "receipt-publication" |
  "database-verification" | "target-connection" | "target-preflight" | "database-restoration" |
  "metadata-reconciliation" | "file-restoration" | "guard-release";

const pgName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/);
const connectionFields = {
  format: z.literal("fcep-offline-postgresql/v1"),
  port: z.number().int().min(1).max(65535),
  database: pgName,
  user: pgName,
  password: z.string().max(1024).refine(p => !/[\x00\r\n]/.test(p)),
};
export const connectionSchema = z.discriminatedUnion("transport", [
  z.object({...connectionFields, transport: z.literal("unix"), socketDirectory: path}).strict(),
  z.object({...connectionFields, transport: z.literal("tls"),
    host: z.string().min(1).max(253).regex(/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/), caFile: path}).strict(),
]);
export type CaptureConnection = z.infer<typeof connectionSchema>;

const ref = z.object({tenantId: uuid, caseId: uuid, evidenceId: uuid}).strict();
const entry = z.discriminatedUnion("state", [
  z.object({ref, state: z.literal("ready"), expiresAt: count, sha256: hash, bytes: count.min(1).max(3145728)}).strict(),
  ...(["pending", "expired", "deleted"] as const).map(state => z.object({ref, state: z.literal(state), expiresAt: count}).strict()),
]);
export const checkpointSchema = z.object({
  ledger: z.object({namespaceId: uuid, revision: count.min(1), entries: z.array(entry).max(10000)}).strict(),
  mac: hash,
}).strict();
export const receiptSchema = z.object({
  format: z.literal("fcep-bound-backup/v2"),
  sourceDatabaseFingerprint: z.string().regex(/^[a-f0-9]{32}$/),
  backupNamespace: uuid,
  snapshot: checkpointSchema,
  chunkBytes: z.literal(1024 * 1024),
  chunks: count.min(1), databaseBytes: count.min(1).max(1024 ** 4), databaseSha256: hash,
  ciphertextBytes: count.min(1), ciphertextSha256: hash, mac: hash,
}).strict();
const keySchema = z.object({format: z.literal("fcep-offline-key/v1"),
  purpose: z.enum(["ledger", "database", "installation-files"]), keyId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), keyHex: hash}).strict();
const authenticationKeySchema = z.object({format: z.literal("fcep-offline-authentication-key/v1"),
  secret: z.string().min(32).max(1024).refine(value => !/[\x00-\x1f\x7f]/.test(value))}).strict();

function refuse(): never { throw Error("Protected offline recovery input unavailable or invalid"); }
export function pathsOverlap(a: string, b: string) { return a === b || a.startsWith(b + sep) || b.startsWith(a + sep); }
export function requireSeparateRoots(roots: readonly string[]) {
  for (let i = 0; i < roots.length; i++) for (let j = 0; j < i; j++) if (pathsOverlap(roots[i], roots[j])) refuse();
}
/** The new directory's entry must itself be durable before it can contain a
 * durable backup. Synchronizing files inside it does not persist its parent. */
export async function createProtectedDirectory(directory: string) {
  path.parse(directory);
  const parentPath = await protectedDirectory(dirname(directory));
  await mkdir(directory, {mode: 0o700});
  const parent = await open(parentPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await parent.sync(); } finally { await parent.close(); }
  await protectedDirectory(directory);
}
export async function readProtectedBytes(file: string, maxBytes: number): Promise<Buffer> {
  path.parse(file);
  await protectedDirectory(dirname(file));
  const h = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await h.stat({bigint: true});
    const mode = Number(before.mode & 0o777n);
    if (!before.isFile() || before.nlink !== 1n || before.uid !== BigInt(process.getuid!()) ||
        ![0o400, 0o600].includes(mode) || before.size < 1n || before.size > BigInt(maxBytes) || await realpath(file) !== file) refuse();
    const raw = Buffer.alloc(Number(before.size) + 1);
    try {
      let offset = 0;
      while (offset < raw.length) {
        const {bytesRead} = await h.read(raw, offset, raw.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      const after = await h.stat({bigint: true}), named = await lstat(file, {bigint: true});
      for (const current of [after, named]) {
        if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino || current.size !== before.size ||
            current.mtimeNs !== before.mtimeNs || current.ctimeNs !== before.ctimeNs || current.mode !== before.mode ||
            current.nlink !== before.nlink || current.uid !== before.uid) refuse();
      }
      if (offset !== Number(before.size)) refuse();
      return Buffer.from(raw.subarray(0, offset));
    } finally { raw.fill(0); }
  } finally { await h.close(); }
}
export async function readProtectedJson<T>(file: string, schema: z.ZodType<T>, limit = MAX_PLAN_BYTES): Promise<T> {
  const raw = await readProtectedBytes(file, limit);
  try { return schema.parse(JSON.parse(raw.toString("utf8"))); }
  finally { raw.fill(0); }
}
export async function readRecoveryKey(file: string, purpose: "ledger" | "database" | "installation-files") {
  const parsed = await readProtectedJson(file, keySchema, 1024);
  if (parsed.purpose !== purpose) refuse();
  return Buffer.from(parsed.keyHex, "hex");
}
export async function readAuthenticationKey(file: string) {
  return (await readProtectedJson(file, authenticationKeySchema, 4096)).secret;
}
/** Completion records are published only once, after their data is durable. */
export async function publishProtectedJson(file: string, value: unknown) {
  path.parse(file);
  const directory = await protectedDirectory(dirname(file));
  const raw = Buffer.from(JSON.stringify(value) + "\n");
  if (raw.length > MAX_CHECKPOINT_FILE_BYTES) { raw.fill(0); refuse(); }
  const temp = join(directory, ".receipt-pending-" + randomBytes(16).toString("hex"));
  let published = false;
  try {
    const h = await open(temp, "wx", 0o600);
    try { await h.writeFile(raw); await h.chmod(0o400); await h.sync(); }
    finally { await h.close(); }
    await link(temp, file);
    published = true;
    await unlink(temp);
    const parent = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await parent.sync(); } finally { await parent.close(); }
  } catch (error) {
    // If a known publication failure occurs, remove only this newly published
    // record. An existing record rejected by link() is never touched.
    if (published) await unlink(file).catch(() => {});
    throw error;
  } finally {
    raw.fill(0);
    await unlink(temp).catch(e => { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; });
  }
}
