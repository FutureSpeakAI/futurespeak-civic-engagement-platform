/**
 * Focused, synthetic operational acceptance against an explicitly selected build.
 *
 * Run inside a fresh loopback-only Linux network namespace as a non-root user:
 *   node operational-smoke.mjs --source /absolute/checkout --revision FULL_SHA --pg-bin /absolute/postgresql/bin
 *
 * This creates its own PostgreSQL cluster, database names, media/private roots,
 * authentication secret and application process. No existing endpoint, database,
 * configuration, native object storage or provider credential is accepted.
 * No worker is started and all external delivery/payments remain disabled.
 */
import assert from "node:assert/strict";
import {spawn, execFile} from "node:child_process";
import {createHash, randomBytes, randomUUID} from "node:crypto";
import {createRequire} from "node:module";
import {networkInterfaces} from "node:os";
import {dirname, isAbsolute, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, writeFile} from "node:fs/promises";

const execute = promisify(execFile);
const ownFile = fileURLToPath(import.meta.url);
const hash = value => createHash("sha256").update(value).digest("hex");
const md5 = value => createHash("md5").update(value).digest("hex");
const pause = milliseconds => new Promise(resolvePause => setTimeout(resolvePause, milliseconds));
const forbiddenAmbient = /^(?:DATABASE_URL|PG|SMTP|MAIL_|POSTMARK|STRIPE|S3_|AWS_|GOOGLE_|APPLE_|MICROSOFT_|BLUESKY_|MASTODON_|FACEBOOK_|INSTAGRAM_|LINKEDIN_|X_TOKEN|PRIVATE_|INSTALLATION_|OWNER_|BETTER_AUTH_|SESSION_|REPLIT_)/;

function argumentsFrom(argv) {
  assert.equal(argv.length, 6, "Expected exactly --source, --revision and --pg-bin.");
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    assert.ok(["--source", "--revision", "--pg-bin"].includes(argv[i]), "Unknown option.");
    assert.ok(!(argv[i] in options), "Duplicate option.");
    options[argv[i]] = argv[i + 1];
  }
  assert.ok(isAbsolute(options["--source"] || ""), "The source checkout must be absolute.");
  assert.ok(isAbsolute(options["--pg-bin"] || ""), "The PostgreSQL binary directory must be absolute.");
  assert.match(options["--revision"] || "", /^[a-f0-9]{40}$/, "An immutable full source SHA is required.");
  return {source: options["--source"], revision: options["--revision"], pgBin: options["--pg-bin"]};
}

async function assertNetworkIsolation() {
  assert.equal(process.platform, "linux", "Linux isolation and process ownership are required.");
  assert.notEqual(process.getuid(), 0, "Run as a non-root fixture owner.");
  const addresses = Object.values(networkInterfaces()).flat().filter(Boolean);
  assert.ok(addresses.length > 0 && addresses.every(address => address.internal),
    "A loopback-only network namespace is required. No test writes were performed.");
  const routes = (await readFile("/proc/self/net/route", "utf8")).trim().split("\n");
  assert.equal(routes.length, 1, "The fixture must have no external IPv4 route.");
}

async function ownedPath(path, {directory = false, mode} = {}) {
  assert.equal(await realpath(path), resolve(path), "Fixture paths must be canonical and unlinked.");
  const info = await lstat(path);
  assert.equal(info.uid, process.getuid(), "Fixture path ownership differs.");
  assert.ok(directory ? info.isDirectory() : info.isFile(), "Unexpected fixture path type.");
  if (mode !== undefined) assert.equal(info.mode & 0o777, mode, "Unsafe fixture permissions.");
  return info;
}

async function trustedExecutable(path) {
  const canonical = await realpath(path);
  const info = await lstat(canonical);
  assert.ok(info.isFile() && (info.mode & 0o111), "Required executable is unavailable.");
  assert.ok(info.uid === 0 || info.uid === process.getuid(), "Untrusted executable owner.");
  assert.equal(info.mode & 0o022, 0, "Required executable is group/world writable.");
  return canonical;
}

async function ownsProcess(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 1, "Missing owned process ID.");
  const status = await readFile("/proc/" + pid + "/status", "utf8");
  assert.equal(Number(status.match(/^Uid:\s+(\d+)/m)?.[1]), process.getuid(), "Process ownership changed.");
  assert.equal(await readlink("/proc/" + pid + "/ns/net"), await readlink("/proc/self/ns/net"),
    "Process escaped the fixture network namespace.");
}

async function ownsListener(pid, port) {
  await ownsProcess(pid);
  const sockets = new Set();
  for (const fd of await readdir("/proc/" + pid + "/fd")) {
    try {
      const link = await readlink("/proc/" + pid + "/fd/" + fd);
      if (link.startsWith("socket:[")) sockets.add(link.slice(8, -1));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  let found = false;
  for (const table of ["tcp", "tcp6"]) {
    let contents;
    try { contents = await readFile("/proc/" + pid + "/net/" + table, "utf8"); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    const lines = contents.trim().split("\n").slice(1);
    for (const line of lines) {
      const fields = line.trim().split(/\s+/);
      const [address, rawPort] = fields[1].split(":");
      if (parseInt(rawPort, 16) !== port || fields[3] !== "0A" || !sockets.has(fields[9])) continue;
      assert.ok(["0100007F", "00000000000000000000000001000000"].includes(address) || /^0+$/.test(address),
        "Unexpected listener address.");
      found = true;
    }
  }
  assert.ok(found, "The HTTP listener is not owned by the fixture process.");
}

export async function runOperationalSmoke(options) {
  await assertNetworkIsolation(); // Before fixture creation, database access or other mutations.
  process.umask(0o077);
  const source = await realpath(options.source);
  const pgBin = await realpath(options.pgBin);
  assert.equal(source, resolve(options.source), "Supply the canonical source checkout.");
  assert.equal(pgBin, resolve(options.pgBin), "Supply the canonical PostgreSQL binary directory.");
  assert.match(options.revision, /^[a-f0-9]{40}$/);
  const node = await trustedExecutable(process.execPath);
  const git = await trustedExecutable("/usr/bin/git");
  const baseEnv = {PATH: pgBin + ":" + dirname(node) + ":/usr/bin:/bin", LANG: "C", LC_ALL: "C"};
  const head = (await execute(git, ["rev-parse", "HEAD"], {cwd: source, env: baseEnv})).stdout.trim();
  assert.equal(head, options.revision, "The checkout does not match the requested source SHA.");
  assert.equal((await execute(git, ["status", "--porcelain", "--untracked-files=no"], {cwd: source, env: baseEnv})).stdout.trim(), "",
    "Tracked source changes must be committed before operational acceptance.");
  const builtApi = join(source, "artifacts/api-server/dist/index.mjs");
  const builtOperations = join(source, "artifacts/api-server/dist/operations-cli.mjs");
  const buildHashes = {api: hash(await readFile(builtApi)), operations: hash(await readFile(builtOperations))};
  const requireFromSource = createRequire(join(source, "artifacts/api-server/package.json"));
  const {Pool} = requireFromSource("pg");
  const binaries = {};
  for (const name of ["initdb", "pg_ctl", "postgres", "pg_dump", "pg_restore"])
    binaries[name] = await trustedExecutable(join(pgBin, name));
  const version = (await execute(binaries.postgres, ["--version"], {env: baseEnv})).stdout;
  assert.ok(Number(version.match(/PostgreSQL\)?\s+(\d+)/)?.[1]) >= 16, "PostgreSQL 16 or later is required.");

  // Do not let an inherited TMPDIR select an installed application's storage.
  const fixture = await mkdtemp(join(await realpath("/tmp"), "fs-operational-"));
  assert.match(fixture, /^\/[A-Za-z0-9_./-]+$/, "The PostgreSQL socket path must contain only safe option characters.");
  await chmod(fixture, 0o700);
  await ownedPath(fixture, {directory: true, mode: 0o700});
  const directories = {};
  for (const name of ["socket", "media", "private", "backups", "restore-media", "restore-private", "logs"]) {
    directories[name] = join(fixture, name);
    await mkdir(directories[name], {mode: 0o700});
    await ownedPath(directories[name], {directory: true, mode: 0o700});
  }
  const origin = "http://127.0.0.1:3000";
  const sourceDatabase = "operational_source_" + randomBytes(6).toString("hex");
  const restoreDatabase = "operational_restore_" + randomBytes(6).toString("hex");
  const clusterDirectory = join(fixture, "pg");
  const privateConfig = JSON.stringify({name: "Synthetic operational fixture", canonicalUrl: origin, timezone: "UTC"});
  const prelaunchConfig = JSON.stringify({openingNotBefore: "2099-01-01T00:00:00.000Z",
    prelaunchPurpose: "Synthetic operational acceptance only."});
  await writeFile(join(directories.private, "installation.json"), privateConfig, {mode: 0o600, flag: "wx"});
  await writeFile(join(directories.private, "prelaunch.json"), prelaunchConfig, {mode: 0o600, flag: "wx"});
  const receipt = {
    format: "fcep-operational-smoke/v1", sourceRevision: head, builtArtifacts: buildHashes,
    helperSha256: hash(await readFile(ownFile)), startedAt: new Date().toISOString(),
    isolation: {nonRoot: true, loopbackOnlyNamespace: true, newPostgresqlCluster: true,
      newDatabaseNames: true, explicitPrivateConfiguration: true, explicitLocalMedia: true,
      inheritedProviderConfiguration: false, externalDelivery: false, payments: false, workerStarted: false},
    checks: [], result: "running",
    limits: [
      "Synthetic fresh installation only; no deployed installation or provider credentials are used.",
      "The caller must build the selected source before this run; exact source SHA and built byte hashes are recorded.",
      "Email delivery and confirmation-link transport are disabled and not tested.",
      "Unsubscribe endpoint uses a fixture-inserted token hash; no public token is exposed.",
      "Ordinary recovery only, with no restricted-evidence history or native object storage.",
      "No real owner activation, public opening, browser or human accessibility acceptance."
    ]
  };
  let phase = "initialize-fixture", pgStarted = false, web = null;
  const pools = new Set();
  const authSecret = randomBytes(32).toString("hex");
  let activeDatabase = sourceDatabase;
  let activeMedia = directories.media;
  let activePrivate = directories.private;
  const sourceSnapshots = {};
  function environment(database = activeDatabase, media = activeMedia, privateDir = activePrivate) {
    assert.ok([sourceDatabase, restoreDatabase].includes(database));
    return {...baseEnv, NODE_ENV: "production", APP_URL: origin, PORT: "3000", BASE_PATH: "/",
      APP_REVISION: head, PROJECT_ROOT: source, PRIVATE_CONFIG_DIR: privateDir, MEDIA_DIR: media,
      BACKUP_DIR: directories.backups, BETTER_AUTH_SECRET: authSecret, REQUIRE_EMAIL_VERIFICATION: "false",
      WORKER_IN_WEB: "false", ALLOW_EXTERNAL_DELIVERY: "false", ALLOW_PAYMENTS: "false",
      REQUIRE_DEPLOYMENT_DATABASE: "true", EXPECTED_DATABASE_FINGERPRINT: md5(database + ":"),
      DATABASE_URL: "postgresql://fixture@localhost:55432/" + database + "?host=" + encodeURIComponent(directories.socket),
      PGHOST: directories.socket, PGPORT: "55432", PGUSER: "fixture", PGDATABASE: database,
      PG_DUMP_BIN: binaries.pg_dump, PG_RESTORE_BIN: binaries.pg_restore};
  }
  async function command(executable, args, {env = baseEnv, cwd = source, label = phase, timeout = 120000} = {}) {
    try {
      const result = await execute(executable, args, {env, cwd, timeout, maxBuffer: 2 * 1024 * 1024});
      await writeFile(join(directories.logs, label + ".log"), result.stdout + result.stderr, {mode: 0o600, flag: "wx"});
      return result;
    } catch (error) {
      await writeFile(join(directories.logs, label + ".log"), String(error.stdout || "") + String(error.stderr || ""), {mode: 0o600, flag: "wx"}).catch(() => {});
      throw new Error("Owned fixture command failed during " + label + ".");
    }
  }
  async function check(label, fn) {
    phase = label;
    const began = Date.now();
    try { await fn(); receipt.checks.push({name: label, status: "passed", milliseconds: Date.now() - began}); }
    catch (error) { receipt.checks.push({name: label, status: "failed"}); throw error; }
  }
  async function connect(database) {
    assert.ok(["postgres", sourceDatabase, restoreDatabase].includes(database));
    await ownedPath(directories.socket, {directory: true, mode: 0o700});
    const socket = await lstat(join(directories.socket, ".s.PGSQL.55432"));
    assert.ok(socket.isSocket() && socket.uid === process.getuid(), "PostgreSQL socket ownership mismatch.");
    const pool = new Pool({host: directories.socket, port: 55432, user: "fixture", database,
      max: 2, connectionTimeoutMillis: 10000, statement_timeout: 15000});
    pools.add(pool);
    const {rows: [identity]} = await pool.query("SELECT current_database() AS db,current_user AS actor,inet_server_addr() IS NULL AS local,current_setting('data_directory') AS directory");
    assert.equal(identity.db, database); assert.equal(identity.actor, "fixture"); assert.equal(identity.local, true);
    assert.equal(await realpath(identity.directory), clusterDirectory, "Database belongs to a different cluster.");
    return pool;
  }
  async function stopWeb() {
    if (!web) return;
    const child = web; web = null;
    if (child.exitCode !== null || child.signalCode !== null) return;
    await ownsProcess(child.pid);
    const exited = new Promise(resolveExit => child.once("exit", resolveExit));
    child.kill("SIGTERM");
    await Promise.race([exited, pause(5000)]);
    if (child.exitCode === null && child.signalCode === null) {
      await ownsProcess(child.pid); child.kill("SIGKILL"); await exited;
    }
  }
  async function startWeb(label) {
    assert.equal(web, null);
    const log = await open(join(directories.logs, label + ".log"), "wx", 0o600);
    web = spawn(node, [builtApi], {cwd: source, env: environment(), stdio: ["ignore", log.fd, log.fd]});
    let spawnError = false;
    web.once("error", () => { spawnError = true; });
    await log.close();
    let ready = false;
    for (let i = 0; i < 100; i++) {
      assert.equal(spawnError, false, "Owned fixture server could not start.");
      assert.ok(web.exitCode === null && web.signalCode === null, "Owned fixture server exited during startup.");
      try {
        await ownsListener(web.pid, 3000);
        const response = await fetch(origin + "/api/healthz", {redirect: "error", signal: AbortSignal.timeout(1500)});
        if (response.ok) { await response.body?.cancel(); ready = true; break; }
        await response.body?.cancel();
      } catch { /* Wait only for this freshly started owned child. */ }
      await pause(200);
    }
    assert.ok(ready, "Owned fixture server did not become healthy.");
  }
  class Session {
    cookies = new Map();
    async request(path, {method = "GET", body, status = 200} = {}) {
      assert.ok(path.startsWith("/") && !path.startsWith("//"));
      await ownsListener(web.pid, 3000);
      const headers = {origin};
      if (body !== undefined) headers["content-type"] = "application/json";
      if (this.cookies.size) headers.cookie = [...this.cookies].map(([key, value]) => key + "=" + value).join("; ");
      const response = await fetch(origin + path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error", signal: AbortSignal.timeout(10000)});
      for (const line of response.headers.getSetCookie()) {
        const first = line.split(";")[0], at = first.indexOf("=");
        if (at < 1) continue;
        const key = first.slice(0, at), value = first.slice(at + 1);
        if (!value || /max-age=0(?:;|$)/i.test(line)) this.cookies.delete(key); else this.cookies.set(key, value);
      }
      assert.ok((Array.isArray(status) ? status : [status]).includes(response.status),
        "Unexpected status for " + path + ": " + response.status);
      return response.json();
    }
    action(action, value, status = 200) { return this.request("/api/action", {method: "POST", body: {action, value}, status}); }
  }
  const guest = new Session(), member = new Session();
  const newsletterEmail = randomUUID() + "@example.invalid";
  const pendingEmail = randomUUID() + "@example.invalid";
  const memberIdentity = {name: "Synthetic operational member", email: randomUUID() + "@example.invalid",
    password: "Synthetic-" + randomBytes(24).toString("hex")};
  const unsubscribeToken = randomBytes(32).toString("hex");
  let database, restored, newsletter, memberId, mediaId, mediaKey, mediaBytes, articleId, queuedSocialId;
  const queueIds = [randomUUID(), randomUUID()];
  const completedJob = randomUUID(), suppressionId = randomUUID();
  try {
    await check("fresh-owned-database-and-configuration", async () => {
      assert.equal(Object.keys(baseEnv).filter(key => forbiddenAmbient.test(key)).length, 0);
      await command(binaries.initdb, ["-D", clusterDirectory, "-A", "trust", "--no-locale", "-U", "fixture"], {label: "initdb"});
      pgStarted = true; // Also clean up a startup that exits after creating postmaster.pid.
      await command(binaries.pg_ctl, ["-D", clusterDirectory, "-l", join(directories.logs, "postgres.log"),
        "-o", "-h '' -k " + directories.socket + " -p 55432 -c unix_socket_permissions=0700", "-w", "start"], {label: "postgres-start"});
      const postmaster = (await readFile(join(clusterDirectory, "postmaster.pid"), "utf8")).trim().split("\n");
      await ownsProcess(Number(postmaster[0])); assert.equal(postmaster[1], clusterDirectory);
      const admin = await connect("postgres");
      for (const name of [sourceDatabase, restoreDatabase]) {
        assert.match(name, /^operational_(source|restore)_[a-f0-9]{12}$/);
        await admin.query('CREATE DATABASE "' + name + '"');
      }
      database = await connect(sourceDatabase); restored = await connect(restoreDatabase);
      for (const pool of [database, restored])
        assert.equal((await pool.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n, 0);
      await command(node, ["--import", "tsx", "src/platform/migrate.ts"],
        {cwd: join(source, "artifacts/api-server"), env: environment(), label: "migrate"});
      await startWeb("initial-web");
      const site = await guest.request("/api/site");
      assert.equal(site.setupRequired, true); assert.equal(site.prelaunch.closed, true);
      assert.equal(site.prelaunch.openingNotBefore, "2099-01-01T00:00:00.000Z");
      assert.equal((await guest.request("/api/session")).authenticated, false);
      await guest.request("/api/records?kind=article", {status: 403});
    });
    await check("explicit-opt-in-required-and-no-rejected-save", async () => {
      await guest.action("newsletter", {email: newsletterEmail, optIn: false}, 400);
      assert.equal((await database.query("SELECT count(*)::int AS n FROM newsletter")).rows[0].n, 0);
      assert.equal((await database.query("SELECT count(*)::int AS n FROM consent_history")).rows[0].n, 0);
    });
    await check("valid-opt-in-persists-unconfirmed-consent-with-delivery-off", async () => {
      const result = await guest.action("newsletter", {email: newsletterEmail, optIn: true});
      assert.equal(result.ok, true); assert.match(result.message, /unavailable|unconfirmed/i);
      newsletter = (await database.query("SELECT * FROM newsletter WHERE email=$1", [newsletterEmail])).rows[0];
      assert.ok(newsletter); assert.equal(newsletter.consent, true); assert.equal(newsletter.confirmed, false);
      assert.equal(newsletter.confirmation_requested_at, null);
      assert.equal((await database.query("SELECT count(*)::int AS n FROM consent_history WHERE subject_id=$1 AND purpose='newsletter' AND granted", [newsletter.id])).rows[0].n, 1);
      assert.equal((await database.query("SELECT count(*)::int AS n FROM jobs WHERE type='mail'")).rows[0].n, 0);
      sourceSnapshots.acknowledgment = result;
    });
    await check("duplicate-signup-is-uniform-and-idempotent", async () => {
      assert.deepEqual(await guest.action("newsletter", {email: newsletterEmail.toUpperCase(), optIn: true}), sourceSnapshots.acknowledgment);
      const rows = (await database.query("SELECT * FROM newsletter WHERE email=$1", [newsletterEmail])).rows;
      assert.equal(rows.length, 1); assert.equal(rows[0].token_hash, newsletter.token_hash);
      assert.equal((await database.query("SELECT count(*)::int AS n FROM consent_history WHERE subject_id=$1 AND granted", [newsletter.id])).rows[0].n, 1);
      await guest.action("newsletter", {email: pendingEmail, optIn: true});
    });
    await check("unsubscribe-endpoint-persists-withdrawal-and-is-idempotent", async () => {
      // Delivery is intentionally off. This token fixture exercises the real
      // endpoint without claiming that an emailed link was delivered.
      await database.query("INSERT INTO newsletter_unsubscribe_tokens(token_hash,subscriber_id) VALUES($1,$2)", [hash(unsubscribeToken), newsletter.id]);
      assert.equal((await guest.action("unsubscribe", {token: unsubscribeToken})).ok, true);
      assert.equal((await guest.action("unsubscribe", {token: unsubscribeToken})).ok, true);
      const row = (await database.query("SELECT * FROM newsletter WHERE id=$1", [newsletter.id])).rows[0];
      assert.equal(row.consent, false); assert.equal(row.confirmed, false); assert.ok(row.unsubscribed_at);
      assert.equal((await database.query("SELECT count(*)::int AS n FROM consent_history WHERE subject_id=$1 AND purpose='newsletter' AND NOT granted", [newsletter.id])).rows[0].n, 1);
      sourceSnapshots.withdrawnAt = row.unsubscribed_at.toISOString();
    });
    await check("synthetic-account-and-restart-persistence", async () => {
      await member.request("/api/auth/sign-up/email", {method: "POST", body: memberIdentity, status: 202});
      await member.request("/api/auth/sign-in/email", {method: "POST", body: {email: memberIdentity.email, password: memberIdentity.password}});
      const session = await member.request("/api/session"); assert.equal(session.authenticated, true);
      assert.deepEqual(session.roles, ["member"]); memberId = session.id; assert.ok(memberId);
      assert.ok((await database.query('SELECT count(*)::int AS n FROM "session"')).rows[0].n > 0);
      await stopWeb(); await startWeb("restarted-web");
      assert.equal((await member.request("/api/session")).id, memberId);
      const row = (await database.query("SELECT * FROM newsletter WHERE id=$1", [newsletter.id])).rows[0];
      assert.equal(row.consent, false); assert.equal(row.unsubscribed_at.toISOString(), sourceSnapshots.withdrawnAt);
      assert.equal((await database.query("SELECT count(*)::int AS n FROM newsletter")).rows[0].n, 2);
      assert.equal((await guest.request("/api/site")).prelaunch.closed, true);
      await stopWeb();
    });
    await check("populate-owned-ordinary-recovery-fixture-with-stopped-services", async () => {
      assert.equal(web, null);
      articleId = randomUUID(); queuedSocialId = randomUUID(); mediaId = randomUUID(); mediaKey = randomUUID();
      mediaBytes = Buffer.from("%PDF-1.4\n% Synthetic ordinary recovery fixture\n%%EOF\n");
      await writeFile(join(directories.media, mediaKey), mediaBytes, {mode: 0o600, flag: "wx"});
      await database.query("INSERT INTO media(id,owner_id,storage_key,content_type,size,alt,status) VALUES($1,$2,$3,'application/pdf',$4,'Synthetic recovery document','ready')",
        [mediaId, memberId, "validated/" + mediaKey, mediaBytes.length]);
      await database.query("INSERT INTO content(id,kind,title,body,status,author_id,author_name,data) VALUES($1,'article','Synthetic retained article','Synthetic recovery content.','draft',$2,'Synthetic member',$3)", [articleId, memberId, {image: "/api/media/" + mediaId}]);
      await database.query("INSERT INTO content(id,kind,title,status,author_id) VALUES($1,'social','Synthetic queued social','queued',$2)", [queuedSocialId, memberId]);
      await database.query("UPDATE membership SET preferences='{\"email\":true}'::jsonb WHERE user_id=$1", [memberId]);
      await database.query("UPDATE newsletter SET confirmed=true,confirmed_at=now() WHERE email=$1", [pendingEmail]);
      await database.query("INSERT INTO jobs(id,type,record_id,payload,status) VALUES($1,'mail',$1,'{}','queued'),($2,'social',$2,'{}','queued'),($3,'media-delete',$3,'{}','completed')", [...queueIds, completedJob]);
      await database.query("INSERT INTO mail_suppressions(id,recipient_key,recipient_masked,reason) VALUES($1,$2,'synthetic@***','complaint')", [suppressionId, hash("synthetic-suppression-" + suppressionId)]);
      await database.query("UPDATE installation SET data=jsonb_set(data,'{launch}','{\"state\":\"open\",\"version\":11,\"notBefore\":\"2020-01-01T00:00:00Z\"}'::jsonb) WHERE id=1");
      const ledger = (await database.query("SELECT to_regclass('public.restricted_evidence_ledger') IS NOT NULL AS present")).rows[0];
      if (ledger.present) assert.equal((await database.query("SELECT count(*)::int AS n FROM restricted_evidence_ledger")).rows[0].n, 0);
      assert.equal((await database.query("SELECT count(*)::int AS n FROM eligibility_sources")).rows[0].n, 0);
    });
    let bundle;
    await check("ordinary-backup-current-built-source", async () => {
      await command(node, [builtOperations, "backup"], {env: environment(), label: "ordinary-backup"});
      const bundles = await readdir(directories.backups);
      assert.equal(bundles.length, 1); assert.match(bundles[0], /^[a-f0-9-]{36}$/);
      bundle = join(directories.backups, bundles[0]);
      const manifest = JSON.parse(await readFile(join(bundle, "manifest.json"), "utf8"));
      assert.equal(manifest.format, "futurespeak-private-backup-1");
      assert.equal(manifest.media.length, 1); assert.equal(manifest.media[0].sha256, hash(mediaBytes));
      assert.ok(manifest.runtimeFiles.some(file => file.file === "installation.json"));
      assert.ok(manifest.runtimeFiles.some(file => file.file === "prelaunch.json" && file.sha256 === hash(prelaunchConfig)));
      assert.equal(manifest.eligibilitySources.length, 0);
    });
    await check("ordinary-restore-to-new-empty-target", async () => {
      assert.equal((await restored.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n, 0);
      assert.deepEqual(await readdir(directories["restore-media"]), []);
      assert.deepEqual(await readdir(directories["restore-private"]), []);
      activeDatabase = restoreDatabase; activeMedia = directories["restore-media"]; activePrivate = directories["restore-private"];
      await command(node, [builtOperations, "restore", bundle],
        {env: {...environment(), RESTORE_CONFIRMATION: "RESTORE INTO EMPTY DATABASE"}, label: "ordinary-restore"});
    });
    await check("restored-closure-sessions-consent-and-external-quarantine", async () => {
      const installation = (await restored.query("SELECT data,owner_activated FROM installation WHERE id=1")).rows[0];
      assert.equal(installation.data.launch.state, "closed"); assert.equal(installation.data.launch.version, 12);
      assert.equal(installation.owner_activated, false);
      for (const table of ["session", "mfa_sessions", "verification"])
        assert.equal((await restored.query('SELECT count(*)::int AS n FROM "' + table + '"')).rows[0].n, 0);
      assert.equal((await restored.query("SELECT preferences->>'email' AS email FROM membership WHERE user_id=$1", [memberId])).rows[0].email, "false");
      const subscriptions = (await restored.query("SELECT * FROM newsletter")).rows;
      assert.equal(subscriptions.length, 2); assert.ok(subscriptions.every(row => !row.confirmed && row.confirmation_requested_at === null));
      const withdrawn = subscriptions.find(row => row.id === newsletter.id);
      assert.equal(withdrawn.consent, false); assert.equal(withdrawn.unsubscribed_at.toISOString(), sourceSnapshots.withdrawnAt);
      assert.equal((await restored.query("SELECT count(*)::int AS n FROM mail_suppressions WHERE id=$1", [suppressionId])).rows[0].n, 1);
      const queued = (await restored.query("SELECT status FROM jobs WHERE id=ANY($1::text[])", [queueIds])).rows;
      assert.equal(queued.length, 2); assert.ok(queued.every(row => row.status === "needs_review"));
      assert.equal((await restored.query("SELECT status FROM jobs WHERE id=$1", [completedJob])).rows[0].status, "completed");
      assert.equal((await restored.query("SELECT status FROM content WHERE id=$1", [queuedSocialId])).rows[0].status, "needs_review");
    });
    await check("restored-content-media-and-private-config-integrity", async () => {
      const article = (await restored.query("SELECT * FROM content WHERE id=$1", [articleId])).rows[0];
      assert.equal(article.body, "Synthetic recovery content."); assert.equal(article.status, "draft");
      assert.equal(article.author_id, memberId); assert.equal(article.data.image, "/api/media/" + mediaId);
      assert.equal(hash(await readFile(join(activeMedia, mediaKey))), hash(mediaBytes));
      assert.equal(await readFile(join(activePrivate, "installation.json"), "utf8"), privateConfig);
      assert.equal(await readFile(join(activePrivate, "prelaunch.json"), "utf8"), prelaunchConfig);
    });
    await check("restored-runtime-rejects-old-session-and-preserves-withdrawal", async () => {
      await startWeb("restored-web");
      assert.equal((await member.request("/api/session")).authenticated, false);
      assert.equal((await guest.request("/api/site")).prelaunch.closed, true);
      await guest.request("/api/records?kind=article", {status: 403});
      assert.equal((await guest.action("unsubscribe", {token: unsubscribeToken})).ok, true);
      assert.equal((await restored.query("SELECT consent FROM newsletter WHERE id=$1", [newsletter.id])).rows[0].consent, false);
      await member.request("/api/auth/sign-in/email", {method: "POST", body: {email: memberIdentity.email, password: memberIdentity.password}});
      const session = await member.request("/api/session");
      assert.equal(session.id, memberId); assert.deepEqual(session.roles, ["member"]);
      await member.request("/api/records?kind=article", {status: 403});
    });
    await check("tested-source-remains-exact-and-clean", async () => {
      assert.equal((await execute(git, ["rev-parse", "HEAD"], {cwd: source, env: baseEnv})).stdout.trim(), head);
      assert.equal((await execute(git, ["status", "--porcelain", "--untracked-files=no"], {cwd: source, env: baseEnv})).stdout.trim(), "");
      assert.equal(hash(await readFile(builtApi)), buildHashes.api);
      assert.equal(hash(await readFile(builtOperations)), buildHashes.operations);
    });
    receipt.result = "passed";
  } catch (error) {
    receipt.result = "failed"; receipt.failedPhase = phase;
    // The detailed command output remains in this private synthetic fixture.
    // Never echo ambient environment, connection strings, cookies or tokens.
    receipt.failure = error instanceof assert.AssertionError ? "Fixture assertion failed." : "Fixture operation failed.";
  } finally {
    await stopWeb().catch(() => { receipt.result = "failed"; receipt.cleanupFailure = "Owned web process did not stop cleanly."; });
    for (const pool of pools) await pool.end().catch(() => { receipt.result = "failed"; receipt.cleanupFailure = "Fixture database connection did not close."; });
    if (pgStarted) {
      try {
        const postmaster = (await readFile(join(clusterDirectory, "postmaster.pid"), "utf8")).trim().split("\n");
        await ownsProcess(Number(postmaster[0])); assert.equal(postmaster[1], clusterDirectory);
        await command(binaries.pg_ctl, ["-D", clusterDirectory, "-m", "fast", "-w", "stop"], {label: "postgres-stop"});
      } catch (error) {
        if (error.code !== "ENOENT") {
          receipt.result = "failed"; receipt.cleanupFailure = "Owned PostgreSQL cluster did not stop cleanly.";
        }
      }
    }
    receipt.finishedAt = new Date().toISOString();
    receipt.passed = receipt.checks.filter(check => check.status === "passed").length;
    receipt.total = receipt.checks.length;
    await writeFile(join(fixture, "result.json"), JSON.stringify(receipt, null, 2) + "\n", {mode: 0o600, flag: "wx"});
  }
  return {receipt, receiptPath: join(fixture, "result.json")};
}

if (process.argv[1] && resolve(process.argv[1]) === ownFile) {
  try {
    const result = await runOperationalSmoke(argumentsFrom(process.argv.slice(2)));
    console.log(JSON.stringify(result));
    if (result.receipt.result !== "passed") process.exitCode = 1;
  } catch (error) {
    console.error(JSON.stringify({result: "not_run", phase: "preflight",
      reason: error instanceof Error ? error.message : "Preflight failed."}));
    process.exitCode = 1;
  }
}
