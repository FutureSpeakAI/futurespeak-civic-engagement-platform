import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import sharp from "sharp";
import { EvidenceVault } from "../src/platform/restricted-evidence/vault";
import { LocalEvidenceObjectStore } from "../src/platform/restricted-evidence/local-store";
import { loadEvidenceKeyring } from "../src/platform/restricted-evidence/keyring";
import type { EvidenceContext } from "../src/platform/restricted-evidence/contracts";

const backendVariables = [
  "EVIDENCE_STORAGE_BACKEND", "EVIDENCE_LOCAL_DIR", "EVIDENCE_KEYRING_FILE",
  "EVIDENCE_S3_BUCKET", "EVIDENCE_S3_PREFIX", "EVIDENCE_S3_ENDPOINT", "EVIDENCE_S3_REGION",
  "EVIDENCE_S3_FORCE_PATH_STYLE", "EVIDENCE_S3_ACCESS_KEY_ID", "EVIDENCE_S3_SECRET_ACCESS_KEY",
  "PRIVATE_OBJECT_DIR", "MEDIA_DIR", "BACKUP_DIR", "S3_BUCKET", "S3_ENDPOINT", "S3_REGION",
  "S3_FORCE_PATH_STYLE", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN",
];
const controlledVariables = [
  ...backendVariables, "NODE_ENV", "DATABASE_URL", "BETTER_AUTH_SECRET", "PROJECT_ROOT",
  "PRIVATE_CONFIG_DIR", "APP_URL", "REPLIT_DEV_DOMAIN", "ALLOW_EXTERNAL_DELIVERY",
  "ALLOW_PAYMENTS", "ELIGIBILITY_SYNTHETIC_FIXTURE", "EXPECTED_DATABASE_FINGERPRINT",
];
const sourceRoot = fileURLToPath(new URL("../../../", import.meta.url));

function configuration(values: Record<string, string> = {}): void {
  for (const name of backendVariables) delete process.env[name];
  Object.assign(process.env, values);
}

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "fs-evidence-facade-"));
  await chmod(directory, 0o700);
  // Remove only this freshly allocated synthetic directory, never installed data.
  t.after(() => rm(directory, { recursive: true, force: true }));
  const evidenceDirectory = join(directory, "evidence"), keyFile = join(directory, "keys.json");
  const encodedKey = randomBytes(32).toString("base64");
  await writeFile(keyFile, JSON.stringify({ version: 1, activeKeyId: "synthetic-current", keys: { "synthetic-current": encodedKey } }), { mode: 0o600 });
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: "purple" } }).png().toBuffer();
  const context: EvidenceContext = {
    sourceId: randomUUID(), applicationId: randomUUID(), subjectId: "synthetic-facade-subject",
    contentType: "image/png", expectedSize: bytes.length,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
  const store = new LocalEvidenceObjectStore({ directory: evidenceDirectory });
  const vault = new EvidenceVault(store, () => loadEvidenceKeyring(keyFile));
  // Seed the isolated object primitive directly. No HTTP intake or DB gate is bypassed.
  await vault.upload(context, bytes); await vault.seal(context);
  const objectKey = `eligibility/${context.sourceId}/sealed`;
  const plaintext = await vault.read(objectKey, context);
  return { directory, evidenceDirectory, keyFile, encodedKey, bytes, context, objectKey, plaintext, store };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
function local(f: Fixture, values: Record<string, string> = {}): void {
  configuration({
    EVIDENCE_STORAGE_BACKEND: "local", EVIDENCE_LOCAL_DIR: f.evidenceDirectory,
    EVIDENCE_KEYRING_FILE: f.keyFile, MEDIA_DIR: join(f.directory, "media"),
    BACKUP_DIR: join(f.directory, "backups"), ...values,
  });
}

test("actual evidence facade with isolated local ciphertext and no database or provider access", { concurrency: false, timeout: 30_000 }, async t => {
  // Save/restore only controlled variable names in memory; never inspect .env,
  // installed configuration, real credentials, databases or external storage.
  const previous = new Map(controlledVariables.map(name => [name, process.env[name]]));
  for (const name of controlledVariables) delete process.env[name];
  Object.assign(process.env, {
    NODE_ENV: "test", DATABASE_URL: "postgresql://fixture@localhost:1/facade_fixture",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), PROJECT_ROOT: sourceRoot,
    APP_URL: "http://localhost:1", ALLOW_EXTERNAL_DELIVERY: "false", ALLOW_PAYMENTS: "false",
  });

  let nativeImports = 0, networkCalls = 0, databaseCalls = 0;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier.includes("@replit/object-storage") || specifier.includes("eligibility-storage-replit")) {
      nativeImports++;
      throw new Error("Native storage must not initialize for independent facade tests.");
    }
    return nextResolve(specifier, context);
  } });
  const noNetwork = () => { networkCalls++; throw new Error("Network access is forbidden in synthetic facade tests."); };
  t.mock.method(net.Socket.prototype, "connect", noNetwork);
  t.mock.method(http, "request", noNetwork);
  t.mock.method(https, "request", noNetwork);
  t.mock.method(globalThis, "fetch", noNetwork);
  syncBuiltinESMExports();

  let closePool: (() => Promise<void>) | undefined;
  t.after(async () => {
    try { await closePool?.(); }
    finally {
      hooks.deregister();
      t.mock.restoreAll();
      syncBuiltinESMExports();
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  });

  const { eligibilityStore, evidenceBackend } = await import("../src/platform/eligibility-storage");
  const { pool, HttpError } = await import("../src/platform/database");
  closePool = () => pool.end();
  const noDatabase = () => { databaseCalls++; throw new Error("Database access is forbidden in synthetic facade tests."); };
  t.mock.method(pool, "query", noDatabase);
  t.mock.method(pool, "connect", noDatabase);
  const denied = (status = 503, secrets: string[] = []) => (error: unknown) => {
    assert(error instanceof HttpError, "Facade must return a bounded HTTP error.");
    assert.equal(error.status, status);
    for (const secret of secrets) assert.equal(error.message.includes(secret), false, "Error must not disclose protected values.");
    return true;
  };

  await t.test("local reads, ciphertext exports and verification need neither Replit nor a network", async child => {
    const f = await fixture(child); local(f);
    assert.equal(evidenceBackend(), "local");
    assert.equal(await eligibilityStore.namespaceFingerprint(), f.store.fingerprint);
    assert.deepEqual(await eligibilityStore.read(f.objectKey, f.context), f.plaintext);
    const exported = await eligibilityStore.exportSealed(f.objectKey, f.context);
    assert.equal(exported.includes(f.plaintext), false);
    assert.equal(exported.toString().includes(f.encodedKey), false);
    await eligibilityStore.verifyExportSealed(f.objectKey, exported, f.context, f.store.fingerprint);
    assert.equal(nativeImports, 0); assert.equal(networkCalls, 0); assert.equal(databaseCalls, 0);
  });

  await t.test("an unset, disabled or unknown backend fails closed", async child => {
    const f = await fixture(child);
    for (const backend of [undefined, "disabled", "unknown-synthetic-backend"]) {
      configuration(backend ? { EVIDENCE_STORAGE_BACKEND: backend } : {});
      await assert.rejects(eligibilityStore.read(f.objectKey, f.context), denied());
    }
  });

  await t.test("missing and wrong keys fail closed without exposing paths or key material", async child => {
    const f = await fixture(child); local(f, { EVIDENCE_KEYRING_FILE: "" });
    await assert.rejects(eligibilityStore.read(f.objectKey, f.context), denied(503, [f.encodedKey, f.directory]));
    local(f, { EVIDENCE_KEYRING_FILE: join(f.directory, "missing-private-keyring.json") });
    await assert.rejects(eligibilityStore.read(f.objectKey, f.context), denied(503, [f.directory]));
    const wrong = randomBytes(32).toString("base64");
    await writeFile(f.keyFile, JSON.stringify({ version: 1, activeKeyId: "synthetic-current", keys: { "synthetic-current": wrong } }), { mode: 0o600 });
    local(f);
    await assert.rejects(eligibilityStore.read(f.objectKey, f.context), denied(503, [f.encodedKey, wrong, f.directory]));
    await assert.rejects(eligibilityStore.exportSealed(f.objectKey, f.context), denied(503, [f.encodedKey, wrong]));
  });

  await t.test("protected keyring revocation is observed on the next read", async child => {
    const f = await fixture(child); local(f);
    await eligibilityStore.read(f.objectKey, f.context);
    await writeFile(f.keyFile, JSON.stringify({ version: 1, activeKeyId: "synthetic-next",
      keys: { "synthetic-current": f.encodedKey, "synthetic-next": randomBytes(32).toString("base64") },
      revokedKeyIds: ["synthetic-current"],
    }), { mode: 0o600 });
    await assert.rejects(eligibilityStore.read(f.objectKey, f.context), denied(503, [f.encodedKey]));
  });

  await t.test("local or S3 configuration cannot open upload authorization, byte upload or sealing", async child => {
    const f = await fixture(child);
    for (const backend of ["local", "s3"]) {
      local(f, { EVIDENCE_STORAGE_BACKEND: backend, EVIDENCE_S3_BUCKET: "synthetic-restricted",
        EVIDENCE_S3_PREFIX: "synthetic-only", EVIDENCE_S3_ENDPOINT: "https://evidence.invalid",
        EVIDENCE_S3_REGION: "us-east-1", EVIDENCE_S3_ACCESS_KEY_ID: "synthetic-access-id",
        EVIDENCE_S3_SECRET_ACCESS_KEY: "synthetic-secret-not-a-provider-credential",
      });
      const incoming = `eligibility/${f.context.sourceId}/incoming`;
      await assert.rejects(eligibilityStore.uploadUrl(incoming), denied());
      await assert.rejects(eligibilityStore.upload(f.context, f.bytes), denied());
      await assert.rejects(eligibilityStore.seal(incoming, f.objectKey, f.bytes.length, "image/png", f.context), denied());
    }
  });

  await t.test("an explicitly selected failing backend never falls back to configured native storage", async child => {
    const f = await fixture(child);
    for (const backend of ["local", "s3", "disabled", "unknown-synthetic-backend"]) {
      local(f, { EVIDENCE_STORAGE_BACKEND: backend, EVIDENCE_LOCAL_DIR: "relative-private-path",
        PRIVATE_OBJECT_DIR: "/synthetic-native-private-namespace", EVIDENCE_S3_BUCKET: "synthetic-restricted",
        EVIDENCE_S3_PREFIX: "synthetic", EVIDENCE_S3_ENDPOINT: "http://not-allowed.invalid",
        EVIDENCE_S3_REGION: "us-east-1", EVIDENCE_S3_ACCESS_KEY_ID: "synthetic-access-id",
        EVIDENCE_S3_SECRET_ACCESS_KEY: "synthetic-secret-not-a-provider-credential",
      });
      assert.equal(evidenceBackend(), backend);
      await assert.rejects(eligibilityStore.read(f.objectKey, f.context), denied(503, ["relative-private-path", "synthetic-secret-not-a-provider-credential"]));
    }
    assert.equal(nativeImports, 0); assert.equal(networkCalls, 0);
  });

  await t.test("evidence directories cannot overlap source, general media or backups", async child => {
    const f = await fixture(child);
    for (const values of [
      { EVIDENCE_LOCAL_DIR: join(sourceRoot, "not-created-private-evidence") },
      { MEDIA_DIR: f.evidenceDirectory }, { MEDIA_DIR: f.directory },
      { BACKUP_DIR: f.directory }, { EVIDENCE_LOCAL_DIR: f.directory, MEDIA_DIR: f.evidenceDirectory },
    ]) {
      local(f, values);
      await assert.rejects(eligibilityStore.read(f.objectKey, f.context), denied(503, [f.directory, f.encodedKey]));
    }
  });

  await t.test("a shared S3 evidence/media bucket is refused before provider initialization", async child => {
    const f = await fixture(child);
    local(f, { EVIDENCE_STORAGE_BACKEND: "s3", EVIDENCE_S3_BUCKET: "synthetic-shared-bucket", S3_BUCKET: "synthetic-shared-bucket" });
    await assert.rejects(eligibilityStore.read(f.objectKey, f.context), denied(503, ["synthetic-shared-bucket"]));
    assert.equal(networkCalls, 0);
  });

  await t.test("keyrings inside source, media, evidence or backup directories are refused", async child => {
    const f = await fixture(child);
    for (const path of [join(sourceRoot, "not-created-key.json"), join(f.directory, "media", "key.json"),
      join(f.evidenceDirectory, "key.json"), join(f.directory, "backups", "key.json")]) {
      local(f, { EVIDENCE_KEYRING_FILE: path });
      await assert.rejects(eligibilityStore.read(f.objectKey, f.context), denied(503, [path, f.encodedKey]));
    }
  });

  await t.test("dot-prefixed child names cannot bypass evidence and key directory separation", async child => {
    const f = await fixture(child);
    for (const directory of [join(sourceRoot, "..evidence"), join(f.directory, "media", "..evidence"),
      join(f.directory, "backups", "..evidence")]) {
      local(f, { EVIDENCE_LOCAL_DIR: directory });
      await assert.rejects(eligibilityStore.namespaceFingerprint(), denied());
    }
    for (const path of [join(sourceRoot, "..keys", "key.json"), join(f.directory, "media", "..keys", "key.json"),
      join(f.evidenceDirectory, "..keys", "key.json"), join(f.directory, "backups", "..keys", "key.json")]) {
      local(f, { EVIDENCE_KEYRING_FILE: path });
      await assert.rejects(eligibilityStore.namespaceFingerprint(), denied());
    }
  });

  await t.test("export verification rejects a changed subject or source namespace", async child => {
    const f = await fixture(child); local(f);
    const exported = await eligibilityStore.exportSealed(f.objectKey, f.context);
    await assert.rejects(eligibilityStore.verifyExportSealed(f.objectKey, exported,
      { ...f.context, subjectId: "different-synthetic-subject" }, f.store.fingerprint), denied());
    await assert.rejects(eligibilityStore.verifyExportSealed(f.objectKey, exported,
      f.context, "0".repeat(64)), denied());
  });

  await t.test("expiry and durable deletion deny subsequent facade reads", async child => {
    const f = await fixture(child); local(f);
    await assert.rejects(eligibilityStore.read(f.objectKey, { ...f.context, expiresAt: new Date(Date.now() - 1_000).toISOString() }), denied(410));
    await eligibilityStore.remove(f.objectKey);
    await eligibilityStore.remove(f.objectKey);
    await assert.rejects(eligibilityStore.read(f.objectKey, f.context), denied(410));
    await assert.rejects(eligibilityStore.exportSealed(f.objectKey, f.context), denied(410));
  });

  await t.test("legacy selection is explicit but plaintext native recovery is refused without importing it", async child => {
    const f = await fixture(child);
    configuration({ PRIVATE_OBJECT_DIR: "/synthetic-native-private-namespace" });
    assert.equal(evidenceBackend(), "replit");
    await assert.rejects(eligibilityStore.exportSealed(f.objectKey, f.context), denied());
    await assert.rejects(eligibilityStore.verifyExportSealed(f.objectKey, Buffer.from("synthetic"), f.context, f.store.fingerprint), denied());
    assert.equal(nativeImports, 0);
  });

  assert.equal(nativeImports, 0, "No independent facade operation may initialize the native adapter.");
  assert.equal(networkCalls, 0, "No provider request or socket connection was attempted.");
  assert.equal(databaseCalls, 0, "No configured database was used.");
  t.diagnostic("Actual facade and filesystem exercised with synthetic objects; database/provider attempts and native imports were blocked and remained zero.");
});
