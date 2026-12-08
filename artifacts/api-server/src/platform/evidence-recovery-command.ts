/** Local-only operator orchestration. Verification never imports a DB driver,
 * the application configuration, providers, HTTP server, or application pool. */
import {timingSafeEqual} from "node:crypto";
import {lstat, readdir, realpath} from "node:fs/promises";
import {dirname, join} from "node:path";
import {LocalRestrictedEvidenceStore} from "./restricted-evidence-local";
import {protectedDirectory, readProtectedKeyring} from "./restricted-evidence-keyring";
import {captureBoundBackupFile, verifyBoundBackupFile} from "./restricted-evidence-stream-backup";
import {checkDumpExecutable, dumpPostgresSnapshot} from "./evidence-pg-streams";
import {assertRecoverySourceUnheld} from "./evidence-recovery-target";
import {restoreEvidenceCommand} from "./evidence-recovery-restore";
import {checkpointInstallationCommand} from "./evidence-recovery-checkpoint-command";
import {captureInstallationFiles, installationFilesStateSha256} from "./installation-recovery-files";
import {captureInstallationCheckpoint, type InstallationCheckpoint} from "./installation-recovery-checkpoint";
import {capturePlanSchema, captureInstallationPlanSchema, checkpointInstallationPlanSchema, verifyPlanSchema, restorePlanSchema, connectionSchema, checkpointSchema, receiptSchema,
  MAX_CHECKPOINT_FILE_BYTES, pathsOverlap, requireSeparateRoots, readProtectedBytes, readProtectedJson,
  readRecoveryKey, publishProtectedJson, createProtectedDirectory, type CapturePlan, type CaptureInstallationPlan, type VerifyPlan, type RecoveryPhase} from "./evidence-recovery-inputs";
import type {RestrictedEvidenceStore} from "./restricted-evidence-core";

type Phase = RecoveryPhase;
function refuse(): never { throw Error("Offline recovery preflight refused the supplied inputs"); }
function distinctKeys(keys: readonly Buffer[]) {
  for (let i = 0; i < keys.length; i++) for (let j = 0; j < i; j++) if (timingSafeEqual(keys[i], keys[j])) refuse();
}
async function inputsOutsideRoots(files: readonly string[], roots: readonly string[], codeRoot: string) {
  if (new Set(files).size !== files.length) refuse();
  for (const file of files) {
    await protectedDirectory(dirname(file));
    if ([codeRoot, ...roots].some(root => pathsOverlap(root, dirname(file)))) refuse();
  }
}
async function emptyBundleForVerification(directory: string) {
  await protectedDirectory(directory);
  if ((await readdir(directory)).sort().join(",") !== "database.enc,receipt.json") refuse();
}
async function prospectiveDirectory(directory: string) {
  await protectedDirectory(dirname(directory));
  try { await lstat(directory); refuse(); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}
/** Cancellation between object operations leaves only quarantined partial
 * output. Never return a buffer read after cancellation to the caller. */
function abortable(store: RestrictedEvidenceStore, signal?: AbortSignal): RestrictedEvidenceStore {
  return {namespaceId: store.namespaceId,
    async read(ref) {
      signal?.throwIfAborted();
      const bytes = await store.read(ref);
      if (signal?.aborted) { bytes.fill(0); signal.throwIfAborted(); }
      return bytes;
    },
    async seal(ref, bytes) { signal?.throwIfAborted(); const result = await store.seal(ref, bytes); signal?.throwIfAborted(); return result; },
    async remove(ref) { signal?.throwIfAborted(); await store.remove(ref); signal?.throwIfAborted(); },
    async tombstoneAbsent(ref) { signal?.throwIfAborted(); await store.tombstoneAbsent(ref); signal?.throwIfAborted(); },
  };
}
async function capture(plan: CapturePlan | CaptureInstallationPlan, planFile: string, codeRoot: string, phase: (p: Phase) => void, signal?: AbortSignal) {
  const installation = "installation" in plan ? plan.installation : undefined;
  const roots = [plan.source.root, plan.backup.root, plan.bundleDirectory, ...(installation ? [installation.bundleDirectory] : [])];
  requireSeparateRoots(roots);
  if (plan.source.namespaceId === plan.backup.namespaceId) refuse();
  await protectedDirectory(plan.source.root);
  await prospectiveDirectory(plan.backup.root);
  await prospectiveDirectory(plan.bundleDirectory);
  if (installation) {
    await prospectiveDirectory(installation.bundleDirectory);
    await protectedDirectory(installation.mediaRoot);
    await protectedDirectory(installation.privateRoot);
    requireSeparateRoots([...roots, installation.mediaRoot, installation.privateRoot]);
  }
  const excludedRoots = [...new Set([...plan.excludedRoots, ...(installation ? [installation.mediaRoot, installation.privateRoot] : [])])];
  const excluded = [codeRoot, ...excludedRoots];
  for (const root of excluded) {
    if (!(await lstat(root)).isDirectory() || await realpath(root) !== root || roots.some(p => pathsOverlap(p, root))) refuse();
  }
  const inputs = [planFile, plan.connectionFile, plan.source.keyringFile, plan.backup.keyringFile, plan.ledgerKeyFile, plan.databaseKeyFile,
    ...(installation ? [installation.filesKeyFile] : [])];
  await inputsOutsideRoots(inputs, [...roots, ...excludedRoots], codeRoot);
  const connection = await readProtectedJson(plan.connectionFile, connectionSchema);
  let ca: Buffer | undefined;
  if (connection.transport === "unix") {
    const s = await lstat(connection.socketDirectory);
    if (!s.isDirectory() || (s.mode & 0o002) || await realpath(connection.socketDirectory) !== connection.socketDirectory) refuse();
    if (roots.some(root => pathsOverlap(root, connection.socketDirectory))) refuse();
  } else {
    await inputsOutsideRoots([...inputs, connection.caFile], [...roots, ...excludedRoots], codeRoot);
    ca = await readProtectedBytes(connection.caFile, 1024 * 1024);
  }
  await checkDumpExecutable(plan.pgDumpExecutable);
  const retained: Buffer[] = [];
  try {
    const ledgerKey = await readRecoveryKey(plan.ledgerKeyFile, "ledger"); retained.push(ledgerKey);
    const databaseKey = await readRecoveryKey(plan.databaseKeyFile, "database"); retained.push(databaseKey);
    const sourceKeys = await readProtectedKeyring(plan.source.keyringFile); retained.push(...sourceKeys.keys.values());
    const backupKeys = await readProtectedKeyring(plan.backup.keyringFile); retained.push(...backupKeys.keys.values());
    const filesKey = installation ? await readRecoveryKey(installation.filesKeyFile, "installation-files") : undefined;
    if (filesKey) retained.push(filesKey);
    distinctKeys(retained);
    signal?.throwIfAborted();
    phase("source-connection");
    // This dynamic import is reached only for capture, after filesystem/key
    // preflight. No DATABASE_URL or inherited PG* defaults are consumed.
    const {Client} = await import("pg");
    const client = new Client({host: connection.transport === "unix" ? connection.socketDirectory : connection.host,
      port: connection.port, database: connection.database, user: connection.user,
      password: async () => connection.password,
      ssl: connection.transport === "unix" ? false : {rejectUnauthorized: true, ca: ca!.toString("utf8")},
      connectionTimeoutMillis: 10000, application_name: "fcep-offline-evidence-capture",
      statement_timeout: 60000, options: "-c default_transaction_read_only=on"});
    // A connection loss is surfaced by the current query/dump and never logged
    // with credentials or server-supplied details.
    let connectionFailed = false;
    client.on("error", () => { connectionFailed = true; });
    try {
      await client.connect();
      signal?.throwIfAborted();
      await assertRecoverySourceUnheld(client);
      // Atomic exclusive creation prevents concurrent captures from sharing an
      // apparently empty output root. Never reuse even an empty existing root.
      await createProtectedDirectory(plan.bundleDirectory);
      await createProtectedDirectory(plan.backup.root);
      phase("snapshot-capture");
      const source = abortable(new LocalRestrictedEvidenceStore(plan.source.root, plan.source.namespaceId, sourceKeys), signal);
      const backup = abortable(new LocalRestrictedEvidenceStore(plan.backup.root, plan.backup.namespaceId, backupKeys), signal);
      let fullCheckpoint: InstallationCheckpoint | undefined;
      const {receipt} = await captureBoundBackupFile({client, source, backup, ledgerKey, databaseKey,
        expectedSourceDatabaseFingerprint: plan.expectedSourceDatabaseFingerprint,
        encryptedDatabasePath: join(plan.bundleDirectory, "database.enc"), maxDatabaseBytes: plan.maxDatabaseBytes, signal,
        dump: snapshotId => dumpPostgresSnapshot({executable: plan.pgDumpExecutable, connection, snapshotId,
          maxSeconds: plan.maxDumpSeconds, signal}),
        ...(installation ? {beforeCommit: async (boundReceipt: import("./restricted-evidence-stream-backup").BoundStreamBackupReceipt) => {
          const files = await captureInstallationFiles({client, mediaRoot: installation.mediaRoot, privateRoot: installation.privateRoot,
            bundleDirectory: installation.bundleDirectory, filesKey: filesKey!, databaseReceiptMac: boundReceipt.mac, signal});
          fullCheckpoint = await captureInstallationCheckpoint({client, namespaceId: source.namespaceId, ledgerKey,
            filesStateSha256: installationFilesStateSha256(files.manifest), purpose: "snapshot",
            databaseReceiptMac: boundReceipt.mac, filesManifestSha256: files.manifestSha256, signal,
            maxStateBytes: "maxStateBytes" in plan ? plan.maxStateBytes : undefined});
        }} : {})});
      signal?.throwIfAborted();
      if (connectionFailed || (await readdir(plan.bundleDirectory)).join(",") !== "database.enc") refuse();
      phase("receipt-publication");
      await publishProtectedJson(join(plan.bundleDirectory, "receipt.json"), receipt);
      if (installation) {
        if (!fullCheckpoint || fullCheckpoint.evidence.mac !== receipt.snapshot.mac) refuse();
        await publishProtectedJson(join(plan.bundleDirectory, "installation-checkpoint.json"), fullCheckpoint);
      }
      signal?.throwIfAborted();
      return {command: installation ? "capture-installation" : "capture", result: "encrypted-candidate-created", receiptPublished: true,
        databaseBytes: receipt.databaseBytes, checkpointRevision: receipt.snapshot.ledger.revision,
        installationFilesCaptured: !!installation,
        independentCheckpointCustodyEstablished: false, wholeInstallationRecoveryVerified: false, activationAllowed: false};
    } finally { await client.end(); }
  } finally { ca?.fill(0); for (const key of retained) key.fill(0); }
}
async function verify(plan: VerifyPlan, planFile: string, codeRoot: string, phase: (p: Phase) => void, signal?: AbortSignal) {
  await emptyBundleForVerification(plan.bundleDirectory);
  if (pathsOverlap(codeRoot, plan.bundleDirectory)) refuse();
  await inputsOutsideRoots([planFile, plan.currentCheckpointFile, plan.ledgerKeyFile, plan.databaseKeyFile], [plan.bundleDirectory], codeRoot);
  const retained: Buffer[] = [];
  try {
    const ledgerKey = await readRecoveryKey(plan.ledgerKeyFile, "ledger"); retained.push(ledgerKey);
    const databaseKey = await readRecoveryKey(plan.databaseKeyFile, "database"); retained.push(databaseKey);
    distinctKeys(retained);
    const receipt = await readProtectedJson(join(plan.bundleDirectory, "receipt.json"), receiptSchema, MAX_CHECKPOINT_FILE_BYTES);
    const current = await readProtectedJson(plan.currentCheckpointFile, checkpointSchema, MAX_CHECKPOINT_FILE_BYTES);
    if (current.ledger.namespaceId !== plan.expectedSourceNamespace || receipt.backupNamespace !== plan.expectedBackupNamespace ||
        plan.expectedSourceNamespace === plan.expectedBackupNamespace) refuse();
    signal?.throwIfAborted();
    phase("database-verification");
    const result = await verifyBoundBackupFile({receipt, current, latestRevision: plan.currentRevision, ledgerKey, databaseKey,
      backup: {namespaceId: plan.expectedBackupNamespace}, encryptedDatabasePath: join(plan.bundleDirectory, "database.enc"),
      maxDatabaseBytes: plan.maxDatabaseBytes, signal});
    signal?.throwIfAborted();
    return {command: "verify-database", result: "database-authenticated-against-supplied-checkpoint",
      databaseBytes: result.databaseBytes, checkpointRevision: result.revision,
      objectBytesVerified: false, independentCheckpointCustodyEstablished: false,
      wholeInstallationRecoveryVerified: false, activationAllowed: false};
  } finally { for (const key of retained) key.fill(0); }
}
export async function runEvidenceRecoveryCommand(args: readonly string[], options: {
  codeRoot: string; phase?: (p: Phase) => void; signal?: AbortSignal;
}) {
  options.signal?.throwIfAborted();
  const [command, file, ...extra] = args;
  if (!file || extra.length || !["capture", "capture-installation", "checkpoint-installation", "verify-database", "restore"].includes(command)) refuse();
  const phase = options.phase ?? (() => {});
  phase("inputs");
  if (command === "capture") return capture(await readProtectedJson(file, capturePlanSchema), file, options.codeRoot, phase, options.signal);
  if (command === "capture-installation") return capture(await readProtectedJson(file, captureInstallationPlanSchema), file, options.codeRoot, phase, options.signal);
  if (command === "checkpoint-installation") return checkpointInstallationCommand(await readProtectedJson(file, checkpointInstallationPlanSchema), file, {
    codeRoot: options.codeRoot, phase, signal: options.signal});
  if (command === "restore") return restoreEvidenceCommand(await readProtectedJson(file, restorePlanSchema), file, {
    codeRoot: options.codeRoot, phase, signal: options.signal});
  return verify(await readProtectedJson(file, verifyPlanSchema), file, options.codeRoot, phase, options.signal);
}
