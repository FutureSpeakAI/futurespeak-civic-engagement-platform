/** Offline pg_dump streaming. No shell, application configuration or DB pool. */
import {spawn, type ChildProcess} from "node:child_process";
import {lstat, realpath} from "node:fs/promises";
import {isAbsolute, resolve} from "node:path";
import {Readable} from "node:stream";
import {pipeline} from "node:stream/promises";
import type {CaptureConnection} from "./evidence-recovery-inputs";

function refuse(): never { throw Error("Offline PostgreSQL capture tool unavailable or failed"); }
export async function checkDumpExecutable(executable: string) {
  if (!isAbsolute(executable) || resolve(executable) !== executable || await realpath(executable) !== executable) refuse();
  const s = await lstat(executable);
  if (!s.isFile() || ![0, process.getuid?.()].includes(s.uid) || (s.mode & 0o022) || !(s.mode & 0o111)) refuse();
}
/** Do not inherit PGHOSTADDR, PGSERVICE, PGOPTIONS, PGPASSFILE or arbitrary
 * process environment. Node's pinned connection and libpq use the same fields. */
export function captureToolEnvironment(connection: CaptureConnection): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C", TZ: "UTC",
    PGHOST: connection.transport === "unix" ? connection.socketDirectory : connection.host,
    PGPORT: String(connection.port), PGDATABASE: connection.database, PGUSER: connection.user,
    PGPASSWORD: connection.password, PGPASSFILE: "/dev/null", PGSERVICEFILE: "/dev/null",
    PGCONNECT_TIMEOUT: "10", PGAPPNAME: "fcep-offline-evidence-capture",
    PGOPTIONS: "-c default_transaction_read_only=on -c statement_timeout=60000",
    PGSSLMODE: connection.transport === "unix" ? "disable" : "verify-full",
    ...(connection.transport === "tls" ? {PGSSLROOTCERT: connection.caFile} : {}),
    PGGSSENCMODE: "disable",
  };
}
export function restoreToolEnvironment(connection: CaptureConnection): NodeJS.ProcessEnv {
  return {...captureToolEnvironment(connection), PGAPPNAME: "fcep-offline-evidence-restore",
    PGOPTIONS: "-c default_transaction_read_only=off -c statement_timeout=60000"};
}
function result(child: ChildProcess): Promise<void> {
  return new Promise((accept, reject) => {
    child.once("error", () => reject(Error("Offline PostgreSQL capture tool could not start")));
    child.once("exit", (code, signal) => code === 0 && !signal ? accept() : reject(Error("Offline PostgreSQL capture tool failed")));
  });
}
async function stop(child: ChildProcess, done: Promise<void>) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) { await done.catch(() => {}); return; }
  child.kill("SIGTERM");
  const force = setTimeout(() => child.kill("SIGKILL"), 2000); force.unref();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([done.catch(() => {}), new Promise<never>((_accept, reject) => {
      deadline = setTimeout(() => {
        child.kill("SIGKILL"); child.unref();
        reject(Error("Offline PostgreSQL capture tool did not stop"));
      }, 5000); deadline.unref();
    })]);
  } finally { clearTimeout(force); clearTimeout(deadline); }
}
export async function* dumpPostgresSnapshot(options: {
  executable: string;
  connection: CaptureConnection;
  snapshotId: string;
  maxSeconds: number;
  signal?: AbortSignal;
}): AsyncGenerator<Buffer> {
  if (!/^[0-9A-Fa-f-]{1,128}$/.test(options.snapshotId) || !Number.isSafeInteger(options.maxSeconds) ||
      options.maxSeconds < 1 || options.maxSeconds > 86400) refuse();
  options.signal?.throwIfAborted();
  await checkDumpExecutable(options.executable);
  const child = spawn(options.executable,
    ["--format=custom", "--no-owner", "--no-privileges", "--no-password", "--snapshot=" + options.snapshotId],
    {env: captureToolEnvironment(options.connection), stdio: ["ignore", "pipe", "ignore"]});
  const done = result(child); done.catch(() => {});
  let cancel!: () => void;
  const aborted = new Promise<never>((_accept, reject) => {
    cancel = () => {
      const error = Error("Offline PostgreSQL capture interrupted or timed out");
      child.stdout!.destroy(error);
      child.kill("SIGTERM");
      reject(error);
    };
  }); aborted.catch(() => {});
  const deadline = setTimeout(cancel, options.maxSeconds * 1000); deadline.unref();
  options.signal?.addEventListener("abort", cancel, {once: true});
  try {
    if (options.signal?.aborted) cancel();
    for await (const chunk of child.stdout!) {
      options.signal?.throwIfAborted();
      if (!Buffer.isBuffer(chunk)) refuse();
      yield chunk;
    }
    // stdout can close successfully before pg_dump exits unsuccessfully.
    await Promise.race([done, aborted]);
  } finally {
    clearTimeout(deadline);
    options.signal?.removeEventListener("abort", cancel);
    child.stdout!.destroy();
    await stop(child, done);
  }
}

/** The caller has authenticated the complete archive and holds a dedicated
 * target. The child receives no ambient libpq defaults, no shell, no passwords
 * in argv, and no permission to clean/drop existing target objects. */
export async function restorePostgresSnapshot(options: {
  executable: string; connection: CaptureConnection; bytes: AsyncIterable<Buffer>;
  maxSeconds: number; signal?: AbortSignal;
}) {
  if (!Number.isSafeInteger(options.maxSeconds) || options.maxSeconds < 1 || options.maxSeconds > 86400) refuse();
  options.signal?.throwIfAborted();
  await checkDumpExecutable(options.executable);
  const child = spawn(options.executable,
    ["--no-owner", "--no-privileges", "--no-tablespaces", "--no-security-labels", "--no-password",
      "--exit-on-error", "--single-transaction", "--dbname=" + options.connection.database],
    {env: restoreToolEnvironment(options.connection), stdio: ["pipe", "ignore", "ignore"]});
  const done = result(child); done.catch(() => {});
  const controller = new AbortController();
  const input = Readable.from(options.bytes, {objectMode: false, highWaterMark: 1024 * 1024});
  const transfer = pipeline(input, child.stdin!, {signal: controller.signal}); transfer.catch(() => {});
  let cancel!: () => void;
  const aborted = new Promise<never>((_accept, reject) => {
    cancel = () => {
      const error = Error("Offline PostgreSQL restore interrupted or timed out");
      controller.abort(error);
      child.kill("SIGTERM");
      reject(error);
    };
  }); aborted.catch(() => {});
  const deadline = setTimeout(cancel, options.maxSeconds * 1000); deadline.unref();
  options.signal?.addEventListener("abort", cancel, {once: true});
  try {
    if (options.signal?.aborted) cancel();
    // A successfully drained stdin alone is not a successful database restore.
    await Promise.race([Promise.all([transfer, done]), aborted]);
  } catch {
    throw Error("Offline PostgreSQL restore failed or was interrupted");
  } finally {
    clearTimeout(deadline);
    options.signal?.removeEventListener("abort", cancel);
    controller.abort(); input.destroy(); child.stdin!.destroy();
    await stop(child, done);
  }
}
