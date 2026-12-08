/** Read-only current-state observation for independently retained authority. */
import {lstat, realpath} from "node:fs/promises";
import {dirname} from "node:path";
import {protectedDirectory} from "./restricted-evidence-keyring";
import {inspectInstallationFiles} from "./installation-recovery-files";
import {captureInstallationCheckpoint} from "./installation-recovery-checkpoint";
import {assertRecoverySourceUnheld} from "./evidence-recovery-target";
import {readProtectedJson, readProtectedBytes, readRecoveryKey, connectionSchema, publishProtectedJson,
  requireSeparateRoots, pathsOverlap, type CheckpointInstallationPlan, type RecoveryPhase} from "./evidence-recovery-inputs";

function refuse(): never { throw Error("Current installation checkpoint preflight refused the supplied inputs"); }
export async function checkpointInstallationCommand(plan: CheckpointInstallationPlan, planFile: string, options: {
  codeRoot: string; phase: (phase: RecoveryPhase) => void; signal?: AbortSignal;
}) {
  const {codeRoot, phase, signal} = options, authorityDirectory = dirname(plan.outputFile);
  const roots = [plan.mediaRoot, plan.privateRoot, authorityDirectory];
  requireSeparateRoots([...roots, codeRoot]);
  for (const root of roots) await protectedDirectory(root);
  try { await lstat(plan.outputFile); refuse(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const inputs = [planFile, plan.connectionFile, plan.ledgerKeyFile];
  const checkInputs = async (files: readonly string[]) => {
    if (new Set(files).size !== files.length) refuse();
    for (const file of files) {
      await protectedDirectory(dirname(file));
      if ([codeRoot, plan.mediaRoot, plan.privateRoot].some(root => pathsOverlap(root, dirname(file))) || file === plan.outputFile) refuse();
    }
  };
  await checkInputs(inputs);
  const connection = await readProtectedJson(plan.connectionFile, connectionSchema);
  let ca: Buffer | undefined, ledgerKey: Buffer | undefined;
  try {
    if (connection.transport === "unix") {
      const socket = await lstat(connection.socketDirectory);
      if (!socket.isDirectory() || socket.mode & 0o002 || await realpath(connection.socketDirectory) !== connection.socketDirectory ||
          roots.some(root => pathsOverlap(root, connection.socketDirectory))) refuse();
    } else {
      await checkInputs([...inputs, connection.caFile]);
      ca = await readProtectedBytes(connection.caFile, 1024 * 1024);
    }
    ledgerKey = await readRecoveryKey(plan.ledgerKeyFile, "ledger");
    signal?.throwIfAborted();
    phase("source-connection");
    const {Client} = await import("pg");
    const client = new Client({host: connection.transport === "unix" ? connection.socketDirectory : connection.host,
      port: connection.port, database: connection.database, user: connection.user, password: async () => connection.password,
      ssl: connection.transport === "unix" ? false : {rejectUnauthorized: true, ca: ca!.toString("utf8")},
      connectionTimeoutMillis: 10000, application_name: "fcep-offline-installation-checkpoint",
      statement_timeout: 60000, options: "-c default_transaction_read_only=on"});
    let connectionFailed = false, transaction = false;
    client.on("error", () => { connectionFailed = true; });
    try {
      await client.connect();
      await assertRecoverySourceUnheld(client);
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); transaction = true;
      const {rows: [identity]} = await client.query("SELECT current_database() AS name,md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint");
      if (identity?.name !== connection.database || identity.fingerprint !== plan.expectedSourceDatabaseFingerprint) refuse();
      phase("snapshot-capture");
      const files = await inspectInstallationFiles({client, mediaRoot: plan.mediaRoot, privateRoot: plan.privateRoot, signal});
      const checkpoint = await captureInstallationCheckpoint({client, namespaceId: plan.sourceNamespace, ledgerKey,
        filesStateSha256: files.stateSha256, purpose: "current", signal, maxStateBytes: plan.maxStateBytes});
      signal?.throwIfAborted();
      if (connectionFailed) refuse();
      await client.query("COMMIT"); transaction = false;
      phase("receipt-publication");
      await publishProtectedJson(plan.outputFile, checkpoint);
      signal?.throwIfAborted();
      return {command: "checkpoint-installation", result: "current-installation-checkpoint-created",
        evidenceRevision: checkpoint.evidence.ledger.revision, mediaFiles: files.mediaFiles, privateFiles: files.privateFiles,
        independentCheckpointCustodyEstablished: false, activationAllowed: false};
    } catch (error) {
      if (transaction) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { await client.end(); }
  } finally { ca?.fill(0); ledgerKey?.fill(0); }
}
