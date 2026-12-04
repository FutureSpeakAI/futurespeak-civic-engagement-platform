import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Readable } from "node:stream";
import sharp from "sharp";
import { PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { EvidenceVault } from "../src/platform/restricted-evidence/vault";
import { loadEvidenceKeyring, parseEvidenceKeyring } from "../src/platform/restricted-evidence/keyring";
import { LocalEvidenceObjectStore } from "../src/platform/restricted-evidence/local-store";
import { S3EvidenceObjectStore, type EvidenceS3Transport } from "../src/platform/restricted-evidence/s3-store";
import { EvidenceStorageError, MAX_EVIDENCE_BYTES, type EvidenceContext, type EvidenceKeyring, type EvidenceObjectStore } from "../src/platform/restricted-evidence/contracts";

const run = promisify(execFile);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const rejected = (...codes: string[]) => (error: unknown) => error instanceof EvidenceStorageError && codes.includes(error.code);
type FixtureTest = { after(fn: () => Promise<void>): void };
async function directory(t: FixtureTest) {
  const root = await mkdtemp(join(tmpdir(), "fs-evidence-vault-"));
  await chmod(root, 0o700);
  // Only this newly allocated synthetic test directory is removed.
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const png = async (background = "red", metadata = false) => {
  let image = sharp({ create: { width: 16, height: 16, channels: 3, background } });
  if (metadata) image = image.withMetadata({ exif: { IFD0: { Artist: "fixture_subject_private", ImageDescription: "synthetic-only-private-metadata" } } });
  return image.png({ compressionLevel: 0 }).toBuffer();
};
function context(bytes: Buffer, expiresAt = new Date(Date.now() + 3_600_000).toISOString()): EvidenceContext {
  return { sourceId: randomUUID(), applicationId: randomUUID(), subjectId: "fixture_subject_private", contentType: "image/png", expectedSize: bytes.length, expiresAt };
}
function ring(activeKeyId = "test-key-one", keys = new Map([[activeKeyId, randomBytes(32)]]), revokedKeyIds = new Set<string>()): EvidenceKeyring {
  return { activeKeyId, keys, revokedKeyIds };
}
const object = (c: EvidenceContext, phase = "sealed") => `eligibility/${c.sourceId}/${phase}`;
const proxy = (store: EvidenceObjectStore, overrides: Partial<EvidenceObjectStore>): EvidenceObjectStore => ({
  fingerprint: store.fingerprint,
  get: key => store.get(key), putIfAbsent: (key, bytes) => store.putIfAbsent(key, bytes),
  delete: key => store.delete(key), list: () => store.list(), ...overrides,
});

async function storage(t: FixtureTest, backend: "local" | "s3") {
  if (backend === "local") {
    const root = await directory(t), store = new LocalEvidenceObjectStore({ directory: root });
    return { store: store as EvidenceObjectStore, tamper: (key: string, bytes: Buffer) => writeFile(join(root, key), bytes, { mode: 0o600 }) };
  }
  const bytes = new Map<string, Buffer>(), prefix = `restricted/${randomUUID()}`;
  const transport: EvidenceS3Transport = { async send(command) {
    const input = command.input as any;
    if (command instanceof PutObjectCommand) {
      assert.equal(input.IfNoneMatch, "*");
      if (bytes.has(input.Key)) throw { name: "PreconditionFailed", $metadata: { httpStatusCode: 412 } };
      bytes.set(input.Key, Buffer.from(input.Body)); return {};
    }
    if (command instanceof GetObjectCommand) {
      const data = bytes.get(input.Key);
      if (!data) throw { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } };
      return { ContentLength: data.length, Body: Readable.from([data]) };
    }
    if (command instanceof DeleteObjectCommand) { bytes.delete(input.Key); return {}; }
    if (command instanceof ListObjectsV2Command) return { Contents: [...bytes.keys()].filter(Key => Key.startsWith(input.Prefix)).map(Key => ({ Key })), IsTruncated: false };
    throw Error("Unsupported fixture command");
  } };
  const store = new S3EvidenceObjectStore({ bucket: "synthetic-evidence", prefix, endpoint: "https://evidence.invalid", region: "us-east-1", client: transport });
  return { store: store as EvidenceObjectStore, async tamper(key: string, data: Buffer) { bytes.set(`${prefix}/${key}`, Buffer.from(data)); } };
}

for (const backend of ["local", "s3"] as const) {
  test(`${backend} vault encrypts inspected evidence and exports ciphertext without subject identifiers or keys`, async t => {
    const { store } = await storage(t, backend), keys = ring(), source = await png("red", true), c = context(source);
    const vault = new EvidenceVault(store, async () => keys);
    const uploaded = await vault.upload(c, source);
    const staged = (await store.get(object(c, "incoming")))!;
    assert.equal(staged.includes(source), false);
    assert.equal(staged.toString().includes(c.subjectId), false);
    assert.equal(staged.toString().includes(c.applicationId), false);
    const sealed = await vault.seal(c);
    assert.equal(sealed.sha256, uploaded.sha256);
    assert.equal(await store.get(object(c, "incoming")), null);
    const plain = await vault.read(object(c), c), meta = await sharp(plain).metadata();
    assert.equal(meta.width, 16); assert.equal(meta.height, 16); assert.equal(meta.exif, undefined);
    assert.equal(plain.includes(Buffer.from("synthetic-only-private-metadata")), false);
    assert.equal(sha(plain), sealed.sha256);
    assert.equal(plain.length, sealed.bytes);
    const exported = await vault.exportSealed(object(c), c);
    assert.deepEqual(exported, await store.get(object(c)));
    assert.equal(exported.includes(plain), false);
    assert.equal(exported.toString().includes(keys.keys.get(keys.activeKeyId)!.toString("base64")), false);
    assert.equal(exported.toString().includes(c.subjectId), false);
  });

  test(`${backend} vault authenticates case, subject, type, declaration, expiry and source identity`, async t => {
    const { store } = await storage(t, backend), source = await png(), c = context(source), keys = ring();
    const vault = new EvidenceVault(store, async () => keys);
    await vault.upload(c, source); await vault.seal(c);
    for (const changed of [
      { applicationId: randomUUID() }, { subjectId: "different_subject" }, { contentType: "image/jpeg" as const },
      { expectedSize: c.expectedSize + 1 }, { expiresAt: new Date(Date.parse(c.expiresAt) + 1_000).toISOString() }, { sourceId: randomUUID() },
    ]) await assert.rejects(vault.read(object(c), { ...c, ...changed }), rejected("integrity", "invalid"));
    await assert.rejects(vault.read(object(c, "incoming"), c), rejected("invalid"));
    await assert.rejects(vault.read(object(c), { ...c, subjectId: "../invalid" }), rejected("invalid"));
  });

  test(`${backend} vault rejects envelope metadata, key, IV, authentication tag and ciphertext substitution`, async t => {
    const { store, tamper } = await storage(t, backend), keys = ring(), source = await png(), c = context(source);
    const vault = new EvidenceVault(store, async () => keys);
    await vault.upload(c, source); await vault.seal(c);
    const original = (await store.get(object(c)))!;
    const mutations: ((value: any) => void)[] = [
      v => { v.header.version = 2; }, v => { v.header.purpose = "general-media"; },
      v => { v.header.namespace = "a".repeat(64); }, v => { v.header.objectKey = object(context(source)); },
      v => { v.header.contextHash = "b".repeat(64); }, v => { v.header.keyId = "unknown-key"; },
      v => { v.extra = true; }, v => { v.header.extra = true; },
      ...["wrappedKey", "content"].flatMap(field => ["iv", "tag", "data"].map(part => (v: any) => {
        const bytes = Buffer.from(v[field][part], "base64"); bytes[0] ^= 1; v[field][part] = bytes.toString("base64");
      })),
      v => { v.content.data = "not-base64!"; }, v => { v.wrappedKey.iv = ""; },
    ];
    for (const mutate of mutations) {
      const value = JSON.parse(original.toString()); mutate(value);
      await tamper(object(c), Buffer.from(JSON.stringify(value)));
      await assert.rejects(vault.read(object(c), c), rejected("integrity", "key-unavailable"));
    }
    await tamper(object(c), Buffer.from("truncated-json{"));
    await assert.rejects(vault.read(object(c), c), rejected("integrity"));
    await tamper(object(c), original);
    assert.ok((await vault.read(object(c), c)).length > 0);
  });

  test(`${backend} vault refuses incorrect types, declarations, oversized images, excess pixels and animation before persistence`, async t => {
    const { store } = await storage(t, backend), vault = new EvidenceVault(store, async () => ring()), source = await png();
    const bad = context(source);
    await assert.rejects(vault.upload({ ...bad, contentType: "image/jpeg" }, source), rejected("invalid"));
    await assert.rejects(vault.upload({ ...bad, expectedSize: source.length + 1 }, source), rejected("invalid"));
    const executable = Buffer.from("MZ this is a synthetic executable-shaped fixture");
    await assert.rejects(vault.upload(context(executable), executable), rejected("invalid"));
    const oversized = Buffer.alloc(MAX_EVIDENCE_BYTES + 1);
    await assert.rejects(vault.upload(context(oversized), oversized), rejected("invalid"));
    const excessPixels = await sharp({ create: { width: 4001, height: 4000, channels: 3, background: "white" } }).png().toBuffer();
    assert.ok(excessPixels.length < MAX_EVIDENCE_BYTES);
    await assert.rejects(vault.upload(context(excessPixels), excessPixels), rejected("invalid"));
    const animation = await sharp(Buffer.from([255,0,0,255,0,0,255,0,0,255,0,0,0,255,0,0,255,0,0,255,0,0,255,0]),
      { raw: { width: 2, height: 4, channels: 3, pageHeight: 2 } }).webp({ loop: 0, delay: [100,100] }).toBuffer();
    assert.equal((await sharp(animation).metadata()).pages, 2);
    await assert.rejects(vault.upload({ ...context(animation), contentType: "image/webp" }, animation), rejected("invalid"));
    assert.deepEqual(await store.list(), []);
  });

  test(`${backend} vault repeated and concurrent uploads preserve immutable bytes and seal retries survive missing incoming`, async t => {
    const { store } = await storage(t, backend), keys = ring(), source = await png(), c = context(source), vault = new EvidenceVault(store, async () => keys);
    const initial = await vault.upload(c, source), incoming = (await store.get(object(c, "incoming")))!;
    const again = await Promise.all([vault.upload(c, source), vault.upload(c, source)]);
    assert.deepEqual(again, [initial, initial]);
    assert.deepEqual(await store.get(object(c, "incoming")), incoming);
    const alternative = await png("blue"); assert.equal(alternative.length, source.length);
    await assert.rejects(vault.upload(c, alternative), rejected("conflict"));
    const sealed = await vault.seal(c), original = (await store.get(object(c)))!;
    assert.equal(await store.get(object(c, "incoming")), null);
    // Models retry after the immutable object completed but a DB commit failed.
    assert.deepEqual(await new EvidenceVault(store, async () => keys).seal(c), sealed);
    assert.deepEqual(await store.get(object(c)), original);
    await assert.rejects(vault.upload(c, source), rejected("conflict"));
  });

  test(`${backend} vault concurrent distinct uploads produce one immutable winner`, async t => {
    const { store } = await storage(t, backend), keys = ring(), a = await png("red"), b = await png("blue"), c = context(a);
    assert.equal(a.length, b.length);
    const vault = new EvidenceVault(store, async () => keys);
    const result = await Promise.allSettled([vault.upload(c, a), vault.upload(c, b)]);
    assert.equal(result.filter(item => item.status === "fulfilled").length, 1);
    const denied = result.find(item => item.status === "rejected") as PromiseRejectedResult;
    assert.ok(rejected("conflict")(denied.reason));
    const winner = result.find(item => item.status === "fulfilled") as PromiseFulfilledResult<{ sha256: string }>;
    await vault.seal(c);
    assert.equal(sha(await vault.read(object(c), c)), winner.value.sha256);
  });

  test(`${backend} vault deletion tombstone survives restart and rejects recreation and recovery`, async t => {
    const { store } = await storage(t, backend), target = await storage(t, backend), source = await png(), c = context(source), keys = ring();
    const vault = new EvidenceVault(store, async () => keys);
    await vault.upload(c, source); await vault.seal(c);
    const backup = await vault.exportSealed(object(c), c);
    await vault.remove(object(c)); await vault.remove(object(c));
    assert.equal(await store.get(object(c)), null);
    assert.deepEqual(await store.list(), [object(c, "tombstone")]);
    const reopened = new EvidenceVault(store, async () => keys);
    await assert.rejects(reopened.read(object(c), c), rejected("deleted"));
    await assert.rejects(reopened.upload(c, source), rejected("deleted"));
    await assert.rejects(reopened.seal(c), rejected("deleted"));
    await assert.rejects(reopened.exportSealed(object(c), c), rejected("deleted"));
    const destination = new EvidenceVault(target.store, async () => keys);
    await destination.remove(object(c));
    await assert.rejects(destination.restoreSealed(object(c), backup, c, store.fingerprint), rejected("deleted"));
    await assert.rejects(destination.remove(object(c, "tombstone")), rejected("invalid"));
  });

  test(`${backend} vault publishes denial before a failed physical deletion and never serves residual ciphertext`, async t => {
    const { store } = await storage(t, backend), source = await png(), c = context(source), keys = ring();
    const normal = new EvidenceVault(store, async () => keys);
    await normal.upload(c, source); await normal.seal(c);
    const failing = new EvidenceVault(proxy(store, { async delete(key) {
      if (key.endsWith("/sealed")) throw new EvidenceStorageError("unavailable", "Synthetic storage outage.");
      await store.delete(key);
    } }), async () => keys);
    await assert.rejects(failing.remove(object(c)), rejected("unavailable"));
    assert.ok(await store.get(object(c)));
    assert.ok(await store.get(object(c, "tombstone")));
    await assert.rejects(normal.read(object(c), c), rejected("deleted"));
    await normal.remove(object(c));
    assert.equal(await store.get(object(c)), null);
  });

  test(`${backend} vault enforces expiry for access, sealing, export and restore while permitting deletion`, async t => {
    const { store } = await storage(t, backend), target = await storage(t, backend), source = await png(), keys = ring();
    let now = Date.now(); const c = context(source, new Date(now + 1000).toISOString());
    const vault = new EvidenceVault(store, async () => keys, () => now);
    await vault.upload(c, source); await vault.seal(c); const exported = await vault.exportSealed(object(c), c);
    now += 1000;
    await assert.rejects(vault.read(object(c), c), rejected("expired"));
    await assert.rejects(vault.upload(c, source), rejected("expired"));
    await assert.rejects(vault.seal(c), rejected("expired"));
    await assert.rejects(vault.exportSealed(object(c), c), rejected("expired"));
    await assert.rejects(new EvidenceVault(target.store, async () => keys, () => now).restoreSealed(object(c), exported, c, store.fingerprint), rejected("expired"));
    await vault.remove(object(c)); assert.equal(await store.get(object(c)), null);
  });

  test(`${backend} vault rotation preserves old-key reads, new writes use the new key, revocation and loss deny access`, async t => {
    const { store } = await storage(t, backend), source = await png(), c = context(source), oldKey = randomBytes(32), newKey = randomBytes(32);
    let keys = ring("old-key", new Map([["old-key", oldKey]]));
    const vault = new EvidenceVault(store, async () => keys);
    await vault.upload(c, source); await vault.seal(c);
    keys = ring("new-key", new Map([["old-key", oldKey], ["new-key", newKey]]));
    assert.ok((await vault.read(object(c), c)).length > 0);
    const second = context(source); await vault.upload(second, source); const receipt = await vault.seal(second);
    assert.equal(receipt.keyId, "new-key");
    keys = ring("new-key", keys.keys as Map<string, Buffer>, new Set(["old-key"]));
    await assert.rejects(vault.read(object(c), c), rejected("key-unavailable"));
    assert.ok((await vault.read(object(second), second)).length > 0);
    keys = ring("new-key", new Map([["new-key", newKey]]));
    await assert.rejects(vault.read(object(c), c), rejected("key-unavailable"));
    keys = ring("old-key", new Map([["old-key", randomBytes(32)]]));
    await assert.rejects(vault.read(object(c), c), rejected("integrity"));
  });

  test(`${backend} vault ciphertext restore authenticates source namespace and rebinds to a different namespace without overwrite`, async t => {
    const sourceStore = await storage(t, backend), target = await storage(t, backend), copied = await storage(t, backend);
    const bytes = await png(), c = context(bytes), oldKey = randomBytes(32), newKey = randomBytes(32);
    const originalRing = ring("old-key", new Map([["old-key", oldKey]]));
    const rotatedRing = ring("new-key", new Map([["old-key", oldKey], ["new-key", newKey]]));
    const source = new EvidenceVault(sourceStore.store, async () => originalRing);
    await source.upload(c, bytes); await source.seal(c); const exported = await source.exportSealed(object(c), c);
    await copied.store.putIfAbsent(object(c), exported);
    await assert.rejects(new EvidenceVault(copied.store, async () => rotatedRing).read(object(c), c), rejected("integrity"));
    await assert.rejects(source.restoreSealed(object(c), exported, c, source.fingerprint), rejected("conflict"));
    const destination = new EvidenceVault(target.store, async () => rotatedRing);
    await assert.rejects(destination.verifyExportSealed(object(c), exported, c, "f".repeat(64)), rejected("integrity"));
    await destination.verifyExportSealed(object(c), exported, c, source.fingerprint);
    await destination.restoreSealed(object(c), exported, c, source.fingerprint);
    assert.deepEqual(await destination.read(object(c), c), await source.read(object(c), c));
    const rebound = (await target.store.get(object(c)))!;
    assert.notDeepEqual(rebound, exported);
    assert.equal(JSON.parse(rebound.toString()).header.namespace, target.store.fingerprint);
    assert.equal(JSON.parse(rebound.toString()).header.keyId, "new-key");
    await assert.rejects(destination.restoreSealed(object(c), exported, c, source.fingerprint), rejected("conflict"));
    assert.deepEqual(await target.store.get(object(c)), rebound);
  });

  test(`${backend} vault missing and incomplete uploads fail without creating sealed evidence`, async t => {
    const { store } = await storage(t, backend), source = await png(), c = context(source), keys = ring();
    const vault = new EvidenceVault(store, async () => keys);
    await assert.rejects(vault.seal(c), rejected("unavailable"));
    await assert.rejects(vault.read(object(c), c), rejected("unavailable"));
    await assert.rejects(vault.upload(c, source.subarray(0, source.length - 1)), rejected("invalid"));
    assert.equal(await store.get(object(c)), null);
    await vault.upload(c, source); await store.delete(object(c, "incoming"));
    await assert.rejects(vault.seal(c), rejected("unavailable"));
  });

  test(`${backend} vault rechecks expiry when an export or sealed retry finishes after its deadline`, async t => {
    const { store } = await storage(t, backend), source = await png(), keys = ring();
    let now = Date.now(); const start = now, c = context(source, new Date(start + 1000).toISOString());
    const original = new EvidenceVault(store, async () => keys, () => now);
    await original.upload(c, source); await original.seal(c);
    const delayed = new EvidenceVault(proxy(store, { async get(key) {
      const bytes = await store.get(key);
      if (key.endsWith("/sealed")) now = start + 1001;
      return bytes;
    } }), async () => keys, () => now);
    now = start; await assert.rejects(delayed.exportSealed(object(c), c), rejected("expired"));
    now = start; await assert.rejects(delayed.seal(c), rejected("expired"));
  });

  test(`${backend} vault cannot recreate incoming bytes when another caller seals during an upload`, async t => {
    const { store } = await storage(t, backend), source = await png(), c = context(source), keys = ring();
    const original = new EvidenceVault(store, async () => keys);
    await original.upload(c, source);
    let raced = false;
    const competing = new EvidenceVault(proxy(store, { async putIfAbsent(key, bytes) {
      if (key.endsWith("/incoming") && !raced) { raced = true; await original.seal(c); }
      return store.putIfAbsent(key, bytes);
    } }), async () => keys);
    await assert.rejects(competing.upload(c, source), rejected("conflict"));
    assert.equal(await store.get(object(c, "incoming")), null);
    assert.ok((await original.read(object(c), c)).length > 0);
  });

  test(`${backend} vault read finishing its final deletion check after expiry refuses plaintext`, async t => {
    const { store } = await storage(t, backend), source = await png(), keys = ring();
    let now = Date.now(); const start = now, c = context(source, new Date(start + 1_000).toISOString());
    const original = new EvidenceVault(store, async () => keys, () => now);
    await original.upload(c, source); await original.seal(c);
    let deletionChecks = 0;
    const delayed = new EvidenceVault(proxy(store, { async get(key) {
      const bytes = await store.get(key);
      if (key.endsWith("/tombstone") && ++deletionChecks === 2) now = start + 1_001;
      return bytes;
    } }), async () => keys, () => now);
    await assert.rejects(delayed.read(object(c), c), rejected("expired"));
  });

  test(`${backend} vault new seal finishing incoming cleanup after expiry cannot report success`, async t => {
    const { store } = await storage(t, backend), source = await png(), keys = ring();
    let now = Date.now(); const start = now, c = context(source, new Date(start + 1_000).toISOString());
    const original = new EvidenceVault(store, async () => keys, () => now);
    await original.upload(c, source);
    const delayed = new EvidenceVault(proxy(store, { async delete(key) {
      await store.delete(key);
      if (key.endsWith("/incoming")) now = start + 1_001;
    } }), async () => keys, () => now);
    await assert.rejects(delayed.seal(c), rejected("expired"));
    await assert.rejects(original.read(object(c), c), rejected("expired"));
  });

  test(`${backend} vault upload finishing its sealed-object check after expiry cannot report success`, async t => {
    const { store } = await storage(t, backend), source = await png(), keys = ring();
    let now = Date.now(); const start = now, c = context(source, new Date(start + 1_000).toISOString());
    let sealedChecks = 0;
    const delayed = new EvidenceVault(proxy(store, { async get(key) {
      const bytes = await store.get(key);
      if (key.endsWith("/sealed") && ++sealedChecks === 2) now = start + 1_001;
      return bytes;
    } }), async () => keys, () => now);
    await assert.rejects(delayed.upload(c, source), rejected("expired"));
  });

  test(`${backend} vault transient deletion-check failure never erases an immutable retry target`, async t => {
    const { store } = await storage(t, backend), source = await png(), c = context(source), keys = ring();
    const original = new EvidenceVault(store, async () => keys);
    await original.upload(c, source);
    const incoming = (await store.get(object(c, "incoming")))!;
    let attemptedWrite = false;
    const failing = new EvidenceVault(proxy(store, {
      async putIfAbsent(key, bytes) {
        const written = await store.putIfAbsent(key, bytes);
        attemptedWrite = true;
        return written;
      },
      async get(key) {
        if (attemptedWrite && key.endsWith("/tombstone"))
          throw new EvidenceStorageError("unavailable", "Synthetic deletion-check outage.");
        return store.get(key);
      },
    }), async () => keys);
    await assert.rejects(failing.upload(c, source), rejected("unavailable"));
    assert.deepEqual(await store.get(object(c, "incoming")), incoming);
    await original.seal(c);
    assert.ok((await original.read(object(c), c)).length > 0);
  });
}

test("keyring parser rejects malformed, oversized, unknown, short and revoked configuration", () => {
  const key = randomBytes(32).toString("base64");
  const valid = { version: 1, activeKeyId: "one", keys: { one: key }, revokedKeyIds: [] };
  assert.equal(parseEvidenceKeyring(JSON.stringify(valid)).keys.get("one")?.length, 32);
  for (const bad of [
    "{", "x".repeat(32769), JSON.stringify({ ...valid, version: 2 }), JSON.stringify({ ...valid, unexpected: true }),
    JSON.stringify({ ...valid, activeKeyId: "missing" }), JSON.stringify({ ...valid, activeKeyId: "../one" }),
    JSON.stringify({ ...valid, keys: { one: randomBytes(31).toString("base64") } }),
    JSON.stringify({ ...valid, keys: { one: `${key} ` } }),
    JSON.stringify({ ...valid, revokedKeyIds: ["one"] }), JSON.stringify({ ...valid, revokedKeyIds: [1] }),
    JSON.stringify({ ...valid, keys: [] }), JSON.stringify({ ...valid, keys: {} }),
  ]) assert.throws(() => parseEvidenceKeyring(bad), rejected("key-unavailable"));
});

test("keyring files require protected regular owned files and reject final or ancestor symlinks", async t => {
  const root = await directory(t), path = join(root, "keys.json");
  const json = JSON.stringify({ version: 1, activeKeyId: "one", keys: { one: randomBytes(32).toString("base64") } });
  await writeFile(path, json, { mode: 0o600 });
  assert.equal((await loadEvidenceKeyring(path)).activeKeyId, "one");
  await chmod(path, 0o644); await assert.rejects(loadEvidenceKeyring(path), rejected("key-unavailable"));
  await chmod(path, 0o400); assert.equal((await loadEvidenceKeyring(path)).activeKeyId, "one");
  await symlink(path, join(root, "linked-keys.json"));
  await assert.rejects(loadEvidenceKeyring(join(root, "linked-keys.json")), rejected("key-unavailable"));
  const other = await directory(t); await symlink(root, join(other, "linked-directory"));
  await assert.rejects(loadEvidenceKeyring(join(other, "linked-directory", "keys.json")), rejected("key-unavailable"));
  await assert.rejects(loadEvidenceKeyring("relative-keys.json"), rejected("key-unavailable"));
  await assert.rejects(loadEvidenceKeyring(root), rejected("key-unavailable"));
  await chmod(path, 0o600); await writeFile(path, "x".repeat(32769));
  await assert.rejects(loadEvidenceKeyring(path), rejected("key-unavailable"));
});

test("keyring reload observes rotation and revocation instead of retaining a stale cache", async t => {
  const root = await directory(t), path = join(root, "keys.json"), oldKey = randomBytes(32).toString("base64"), newKey = randomBytes(32).toString("base64");
  await writeFile(path, JSON.stringify({ version: 1, activeKeyId: "old", keys: { old: oldKey } }), { mode: 0o600 });
  assert.equal((await loadEvidenceKeyring(path)).activeKeyId, "old");
  await writeFile(path, JSON.stringify({ version: 1, activeKeyId: "new", keys: { old: oldKey, new: newKey }, revokedKeyIds: ["old"] }));
  const loaded = await loadEvidenceKeyring(path);
  assert.equal(loaded.activeKeyId, "new"); assert.equal(loaded.revokedKeyIds.has("old"), true);
});

test("keyring loader rejects a FIFO promptly without waiting for a writer", async t => {
  const root = await directory(t), path = join(root, "keys.fifo");
  await run("mkfifo", ["-m", "600", path]);
  let settled = false;
  const pending = loadEvidenceKeyring(path).then(() => { settled = true; throw Error("FIFO was accepted"); }, error => { settled = true; assert.ok(rejected("key-unavailable")(error)); });
  await new Promise(resolve => setTimeout(resolve, 200));
  const rejectedPromptly = settled;
  if (!settled) {
    // Release a vulnerable blocking reader so the test process cannot hang.
    const writer = await open(path, constants.O_WRONLY | constants.O_NONBLOCK);
    try { await writer.writeFile("not a keyring"); } finally { await writer.close(); }
  }
  await pending;
  assert.equal(rejectedPromptly, true, "A non-regular key file blocked before fstat could reject it.");
});
