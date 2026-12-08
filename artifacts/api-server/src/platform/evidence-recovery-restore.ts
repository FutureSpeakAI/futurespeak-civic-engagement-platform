/** Protected offline restore orchestration. Never imports application config,
 * the application pool, providers or HTTP. All output remains a closed site. */
import {createHash, timingSafeEqual} from "node:crypto";
import {lstat, readdir} from "node:fs/promises";
import {dirname, join} from "node:path";
import {LocalRestrictedEvidenceStore} from "./restricted-evidence-local";
import {protectedDirectory, readProtectedKeyring} from "./restricted-evidence-keyring";
import {verifyBoundBackupFile, restoreBoundBackupFile} from "./restricted-evidence-stream-backup";
import {reconcileRestoredEvidenceDatabase} from "./restricted-evidence-database-recovery";
import {prepareInstallationFiles, installationFilesStateSha256} from "./installation-recovery-files";
import {installationCheckpointSchema, assertCurrentInstallationCheckpoint, fingerprintInstallationDatabase} from "./installation-recovery-checkpoint";
import {checkDumpExecutable, restorePostgresSnapshot} from "./evidence-pg-streams";
import {prepareRecoveryTarget, holdRecoveryTarget, releaseRecoveryTarget, assertNoOtherRecoveryConnections} from "./evidence-recovery-target";
import type {RestrictedEvidenceStore} from "./restricted-evidence-core";
import {receiptSchema, connectionSchema, readProtectedJson, readProtectedBytes,
  readRecoveryKey, readAuthenticationKey, createProtectedDirectory, publishProtectedJson,
  pathsOverlap, requireSeparateRoots, MAX_CHECKPOINT_FILE_BYTES, type RestorePlan, type RecoveryPhase} from "./evidence-recovery-inputs";

function refuse(): never { throw Error("Offline restore preflight refused the supplied inputs"); }
async function prospectiveDirectory(directory: string) {
  await protectedDirectory(dirname(directory));
  try { await lstat(directory); refuse(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}
function distinctKeys(keys: readonly Buffer[]) {
  for (let i = 0; i < keys.length; i++) for (let j = 0; j < i; j++) if (timingSafeEqual(keys[i], keys[j])) refuse();
}
function cancellable(store: RestrictedEvidenceStore, signal?: AbortSignal): RestrictedEvidenceStore {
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

export async function restoreEvidenceCommand(plan: RestorePlan, planFile: string, options: {
  codeRoot: string; phase: (phase: RecoveryPhase) => void; signal?: AbortSignal;
}) {
  const {signal, phase, codeRoot} = options;
  const installation = plan.installation;
  if (!installation) refuse();
  const roots = [plan.bundleDirectory, plan.backup.root, plan.target.root, plan.receiptDirectory,
    installation.bundleDirectory, installation.mediaRoot, installation.privateRoot];
  requireSeparateRoots([...roots, codeRoot]);
  if (plan.expectedBackupNamespace !== plan.backup.namespaceId ||
      new Set([plan.expectedSourceNamespace, plan.backup.namespaceId, plan.target.namespaceId]).size !== 3) refuse();
  await protectedDirectory(plan.bundleDirectory);
  await protectedDirectory(plan.backup.root);
  if ((await readdir(plan.bundleDirectory)).sort().join(",") !== "database.enc,installation-checkpoint.json,receipt.json") refuse();
  await prospectiveDirectory(plan.target.root);
  await prospectiveDirectory(plan.receiptDirectory);
  await protectedDirectory(installation.bundleDirectory);
  await prospectiveDirectory(installation.mediaRoot);
  await prospectiveDirectory(installation.privateRoot);
  const inputs = [planFile, plan.currentCheckpointFile, plan.ledgerKeyFile, plan.databaseKeyFile,
    plan.backup.keyringFile, plan.target.keyringFile, plan.targetConnectionFile, plan.authenticationKeyFile, installation.filesKeyFile];
  const inputPaths = async (paths: readonly string[]) => {
    if (new Set(paths).size !== paths.length) refuse();
    for (const file of paths) {
      await protectedDirectory(dirname(file));
      if ([codeRoot, ...roots].some(root => pathsOverlap(root, dirname(file)))) refuse();
    }
  };
  await inputPaths(inputs);
  const connection = await readProtectedJson(plan.targetConnectionFile, connectionSchema);
  let ca: Buffer | undefined;
  if (connection.transport === "unix") {
    const directory = await lstat(connection.socketDirectory);
    if (!directory.isDirectory() || (directory.mode & 0o002) || roots.some(root => pathsOverlap(root, connection.socketDirectory))) refuse();
    // protected connection inputs require canonical socket paths too.
    const {realpath} = await import("node:fs/promises");
    if (await realpath(connection.socketDirectory) !== connection.socketDirectory) refuse();
  } else {
    await inputPaths([...inputs, connection.caFile]);
    ca = await readProtectedBytes(connection.caFile, 1024 * 1024);
  }
  await checkDumpExecutable(plan.pgRestoreExecutable);
  const retained: Buffer[] = [];
  try {
    const ledgerKey = await readRecoveryKey(plan.ledgerKeyFile, "ledger"); retained.push(ledgerKey);
    const databaseKey = await readRecoveryKey(plan.databaseKeyFile, "database"); retained.push(databaseKey);
    const backupKeys = await readProtectedKeyring(plan.backup.keyringFile); retained.push(...backupKeys.keys.values());
    const targetKeys = await readProtectedKeyring(plan.target.keyringFile); retained.push(...targetKeys.keys.values());
    const filesKey = await readRecoveryKey(installation.filesKeyFile, "installation-files"); retained.push(filesKey);
    distinctKeys(retained);
    const authenticationKey = await readAuthenticationKey(plan.authenticationKeyFile);
    if (retained.some(key => key.toString("hex") === authenticationKey)) refuse();
    const receipt = await readProtectedJson(join(plan.bundleDirectory, "receipt.json"), receiptSchema, MAX_CHECKPOINT_FILE_BYTES);
    const full = assertCurrentInstallationCheckpoint(
      await readProtectedJson(join(plan.bundleDirectory, "installation-checkpoint.json"), installationCheckpointSchema, MAX_CHECKPOINT_FILE_BYTES),
      await readProtectedJson(plan.currentCheckpointFile, installationCheckpointSchema, MAX_CHECKPOINT_FILE_BYTES), ledgerKey);
    const current = full.current.evidence;
    if (current.ledger.namespaceId !== plan.expectedSourceNamespace || receipt.snapshot.ledger.namespaceId !== plan.expectedSourceNamespace ||
        receipt.backupNamespace !== plan.expectedBackupNamespace || receipt.sourceDatabaseFingerprint === plan.expectedTargetDatabaseFingerprint) refuse();
    const preparedFiles = await prepareInstallationFiles({bundleDirectory: installation.bundleDirectory,
      filesKey, databaseReceiptMac: receipt.mac, signal});
    if (full.snapshot.sourceDatabaseFingerprint !== receipt.sourceDatabaseFingerprint ||
        full.snapshot.evidence.mac !== receipt.snapshot.mac || full.snapshot.databaseReceiptMac !== receipt.mac ||
        full.snapshot.filesManifestSha256 !== preparedFiles.manifestSha256 ||
        full.snapshot.filesStateSha256 !== installationFilesStateSha256(preparedFiles.manifest)) refuse();
    const backup = cancellable(new LocalRestrictedEvidenceStore(plan.backup.root, plan.backup.namespaceId, backupKeys), signal);
    const common = {receipt, current, latestRevision: plan.currentRevision, ledgerKey, databaseKey, backup,
      encryptedDatabasePath: join(plan.bundleDirectory, "database.enc"), maxDatabaseBytes: plan.maxDatabaseBytes, signal};
    signal?.throwIfAborted();
    phase("database-verification");
    await verifyBoundBackupFile(common);
    // Read and authenticate all presently live objects before creating a target.
    // Restoration verifies them again and rechecks expiry at the write boundary.
    for (const entry of current.ledger.entries) {
      signal?.throwIfAborted();
      if (entry.state !== "ready" || entry.expiresAt <= Date.now()) continue;
      const bytes = await backup.read(entry.ref);
      try {
        if (bytes.length !== entry.bytes || createHash("sha256").update(bytes).digest("hex") !== entry.sha256) refuse();
      } finally { bytes.fill(0); }
    }
    signal?.throwIfAborted();
    const {symmetricEncrypt, symmetricDecrypt} = await import("better-auth/crypto");
    const revokedBackupCodes = await symmetricEncrypt({key: authenticationKey, data: "[]"});
    phase("target-connection");
    const {Client} = await import("pg");
    const client = new Client({host: connection.transport === "unix" ? connection.socketDirectory : connection.host,
      port: connection.port, database: connection.database, user: connection.user, password: async () => connection.password,
      ssl: connection.transport === "unix" ? false : {rejectUnauthorized: true, ca: ca!.toString("utf8")},
      connectionTimeoutMillis: 10000, application_name: "fcep-offline-evidence-recovery",
      statement_timeout: 60000, options: "-c default_transaction_read_only=off"});
    let connectionFailed = false;
    client.on("error", () => { connectionFailed = true; });
    try {
      await client.connect();
      signal?.throwIfAborted();
      phase("target-preflight");
      await prepareRecoveryTarget(client, {database: connection.database,
        expectedFingerprint: plan.expectedTargetDatabaseFingerprint, sourceFingerprint: receipt.sourceDatabaseFingerprint});
      signal?.throwIfAborted();
      // From here onward every failure intentionally retains the DB hold.
      await holdRecoveryTarget(client);
      await createProtectedDirectory(plan.receiptDirectory);
      await createProtectedDirectory(plan.target.root);
      const target = cancellable(new LocalRestrictedEvidenceStore(plan.target.root, plan.target.namespaceId, targetKeys), signal);
      phase("database-restoration");
      const restored = await restoreBoundBackupFile({...common, target,
        targetDatabaseFingerprint: plan.expectedTargetDatabaseFingerprint,
        restoreDatabase: bytes => restorePostgresSnapshot({executable: plan.pgRestoreExecutable, connection, bytes,
          maxSeconds: plan.maxRestoreSeconds, signal})});
      signal?.throwIfAborted();
      await assertNoOtherRecoveryConnections(client);
      phase("metadata-reconciliation");
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      try {
        const state = await fingerprintInstallationDatabase(client, {signal, maxStateBytes: plan.maxStateBytes, allowRecoveryGuard: true});
        if (state.sha256 !== full.snapshot.databaseStateSha256) refuse();
      } finally { await client.query("ROLLBACK"); }
      // A different secret must not silently make every restored MFA credential
      // unreadable. Empty MFA inventories cannot prove original secret custody.
      const mfa = await client.query('SELECT secret FROM "twoFactor" LIMIT 10001');
      if (mfa.rows.length > 10000) refuse();
      for (const row of mfa.rows) {
        signal?.throwIfAborted();
        if (typeof row.secret !== "string" || !row.secret || row.secret.length > 8192) refuse();
        const secret = await symmetricDecrypt({key: authenticationKey, data: row.secret});
        if (!secret || secret.length > 1024) refuse();
      }
      const reconciled = await reconcileRestoredEvidenceDatabase({client, target, snapshot: receipt.snapshot,
        current, latestRevision: plan.currentRevision, ledgerKey,
        expectedDatabaseFingerprint: plan.expectedTargetDatabaseFingerprint,
        sourceDatabaseFingerprint: receipt.sourceDatabaseFingerprint, appUrl: plan.appUrl, revokedBackupCodes});
      signal?.throwIfAborted();
      phase("file-restoration");
      const installationFiles = await preparedFiles.restore({client, mediaRoot: installation.mediaRoot, privateRoot: installation.privateRoot});
      signal?.throwIfAborted();
      if (connectionFailed) refuse();
      phase("receipt-publication");
      await publishProtectedJson(join(plan.receiptDirectory, "checkpoint.json"), reconciled.checkpoint);
      await publishProtectedJson(join(plan.receiptDirectory, "recovery.json"), {
        format: "fcep-offline-recovery-result/v1", verifiedAt: new Date().toISOString(),
        result: "verified-held-recovery-prepared", runtimeHoldPresentAtPublication: true,
        runtimeHoldReleaseConfirmed: false,
        sourceDatabaseFingerprint: receipt.sourceDatabaseFingerprint,
        targetDatabaseFingerprint: plan.expectedTargetDatabaseFingerprint,
        sourceReceiptMac: receipt.mac, targetNamespace: target.namespaceId,
        checkpointMac: reconciled.checkpoint.mac, databaseBytes: receipt.databaseBytes,
        restoredObjects: restored.restored, tombstones: restored.tombstones,
        sourceRows: reconciled.sourceRows, ledgerEntries: reconciled.ledgerEntries,
        orphanTombstones: reconciled.orphanTombstones,
        installationFiles, installationCheckpointMac: full.snapshot.mac,
        mfaKeyValidatedRecords: mfa.rows.length,
        independentCheckpointCustodyEstablished: false, wholeInstallationRecoveryVerified: true, activationAllowed: false,
      });
      signal?.throwIfAborted();
      if (connectionFailed) refuse();
      phase("guard-release");
      // Last fallible recovery operation. A durable receipt alone never grants
      // activation; runtime remains blocked if guard removal cannot finish.
      await releaseRecoveryTarget(client, plan.expectedTargetDatabaseFingerprint);
      return {command: "restore", result: "installation-restored-closed", databaseBytes: receipt.databaseBytes,
        restoredObjects: restored.restored, tombstones: restored.tombstones, sourceRows: reconciled.sourceRows,
        installationFiles, runtimeHoldReleaseConfirmed: true,
        independentCheckpointCustodyEstablished: false, wholeInstallationRecoveryVerified: true, activationAllowed: false};
    } finally { await client.end().catch(() => {}); }
  } finally { ca?.fill(0); for (const key of retained) key.fill(0); }
}
