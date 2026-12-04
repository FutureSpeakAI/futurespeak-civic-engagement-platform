import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, lstat, mkdtemp, readFile, readdir, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PassThrough, Readable } from "node:stream";
import { PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { LocalEvidenceObjectStore } from "../src/platform/restricted-evidence/local-store";
import { S3EvidenceObjectStore, type EvidenceS3Transport } from "../src/platform/restricted-evidence/s3-store";
import { EvidenceStorageError, MAX_ENVELOPE_BYTES } from "../src/platform/restricted-evidence/contracts";

const run = promisify(execFile);
const key = (phase = "sealed") => `eligibility/${randomUUID()}/${phase}`;
const isSafeError = (error: unknown) => error instanceof EvidenceStorageError &&
  !/secret-fixture|outside-fixture|credential|s3\.invalid|fs-evidence-adapter-/.test(error.message);
async function directory(t: { after(fn: () => Promise<void>): void }) {
  const path = await mkdtemp(join(tmpdir(), "fs-evidence-adapter-"));
  await chmod(path, 0o700);
  // This test owns this exact freshly created temporary directory.
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("local ciphertext persists across instances with private modes and create-only semantics", async t => {
  const root = await directory(t), object = key(), bytes = randomBytes(1024);
  const first = new LocalEvidenceObjectStore({ directory: root });
  assert.equal(await first.putIfAbsent(object, bytes), true);
  assert.equal(await first.putIfAbsent(object, Buffer.from("replacement")), false);
  const reopened = new LocalEvidenceObjectStore({ directory: root });
  assert.equal(reopened.fingerprint, first.fingerprint);
  assert.deepEqual(await reopened.get(object), bytes);
  assert.equal((await lstat(join(root, object))).mode & 0o777, 0o600);
  assert.equal((await lstat(join(root, "eligibility"))).mode & 0o777, 0o700);
  assert.deepEqual(await reopened.list(), [object]);
  await reopened.delete(object); await reopened.delete(object);
  assert.equal(await reopened.get(object), null);
  assert.deepEqual(await reopened.list(), []);
});

test("local simultaneous processes cannot overwrite a sealed object", async t => {
  const root = await directory(t), object = key();
  const moduleUrl = new URL("../src/platform/restricted-evidence/local-store.ts", import.meta.url).href;
  const source = `const {LocalEvidenceObjectStore}=await import(${JSON.stringify(moduleUrl)}); const store=new LocalEvidenceObjectStore({directory:process.argv[1]}); const created=await store.putIfAbsent(process.argv[2],Buffer.from(process.argv[3]));process.stdout.write(JSON.stringify({created,payload:process.argv[3]}));`;
  const results = await Promise.all(["first-synthetic", "second-synthetic", "third-synthetic"].map(payload =>
    run(process.execPath, ["--import", "tsx", "--input-type=module", "-e", source, root, object, payload], { maxBuffer: 4096 })));
  const outcomes = results.map(item => JSON.parse(item.stdout));
  assert.equal(outcomes.filter(item => item.created).length, 1);
  const stored = await new LocalEvidenceObjectStore({ directory: root }).get(object);
  assert.equal(stored?.toString(), outcomes.find(item => item.created).payload);
  assert.deepEqual((await readdir(join(root, object, ".."))).sort(), ["sealed"]);
});

test("local refuses path guessing, oversized writes, and unsafe roots before changing files", async t => {
  const root = await directory(t), store = new LocalEvidenceObjectStore({ directory: root });
  const bytes = Buffer.from("synthetic ciphertext");
  for (const bad of ["../outside-fixture", "/tmp/outside-fixture", "uploads/test", "eligibility/not-a-uuid/sealed", key("../sealed"), key("sealed/extra")]) {
    await assert.rejects(store.get(bad), isSafeError);
    await assert.rejects(store.putIfAbsent(bad, bytes), isSafeError);
    await assert.rejects(store.delete(bad), isSafeError);
  }
  await assert.rejects(store.putIfAbsent(key(), Buffer.alloc(MAX_ENVELOPE_BYTES + 1)), isSafeError);
  await assert.rejects(store.putIfAbsent(key(), Buffer.alloc(0)), isSafeError);
  assert.deepEqual(await readdir(root), []);
  assert.throws(() => new LocalEvidenceObjectStore({ directory: "relative" }), isSafeError);
  await chmod(root, 0o755);
  await assert.rejects(store.putIfAbsent(key(), bytes), isSafeError);
});

test("local refuses symlinked roots, parents, object directories and final files", async t => {
  const parent = await directory(t), outside = await directory(t);
  const target = join(parent, "outside-fixture");
  await symlink(outside, target);
  await assert.rejects(new LocalEvidenceObjectStore({ directory: target }).get(key()), isSafeError);
  await assert.rejects(new LocalEvidenceObjectStore({ directory: join(target, "child") }).putIfAbsent(key(), Buffer.from("x")), isSafeError);
  assert.deepEqual(await readdir(outside), []);
  const root = await directory(t), store = new LocalEvidenceObjectStore({ directory: root });
  await symlink(outside, join(root, "eligibility"));
  await assert.rejects(store.putIfAbsent(key(), Buffer.from("x")), isSafeError);
  await rm(join(root, "eligibility"));
  const object = key();
  await store.putIfAbsent(object, Buffer.from("synthetic ciphertext"));
  await store.delete(object);
  const secret = join(outside, "secret-fixture");
  await writeFile(secret, "untouched", { mode: 0o600 });
  await symlink(secret, join(root, object));
  await assert.rejects(store.get(object), isSafeError);
  await assert.rejects(store.putIfAbsent(object, Buffer.from("replacement")), isSafeError);
  await assert.rejects(store.delete(object), isSafeError);
  await assert.rejects(store.list(), isSafeError);
  assert.equal(await readFile(secret, "utf8"), "untouched");
});

test("local bounds malformed stored bytes but permits their safe deletion", async t => {
  const root = await directory(t), object = key(), store = new LocalEvidenceObjectStore({ directory: root });
  await store.putIfAbsent(object, Buffer.from("synthetic ciphertext"));
  await truncate(join(root, object), MAX_ENVELOPE_BYTES + 1);
  await assert.rejects(store.get(object), isSafeError);
  await store.delete(object);
  assert.equal(await store.get(object), null);
});

test("local listing is complete or refuses; crashed-writer temporary bytes are cleaned conservatively", async t => {
  const root = await directory(t), object = key(), store = new LocalEvidenceObjectStore({ directory: root });
  await store.putIfAbsent(object, Buffer.from("ciphertext"));
  const old = join(root, object, "..", `.pending-${randomUUID()}`);
  const recent = join(root, object, "..", `.pending-${randomUUID()}`);
  await writeFile(old, "encrypted interrupted fixture", { mode: 0o600 });
  await writeFile(recent, "encrypted active fixture", { mode: 0o600 });
  await utimes(old, new Date(0), new Date(0));
  assert.deepEqual(await store.list(), [object]);
  await assert.rejects(lstat(old), { code: "ENOENT" });
  assert.equal((await lstat(recent)).isFile(), true);
  await store.putIfAbsent(key(), Buffer.from("second"));
  const limited = new LocalEvidenceObjectStore({ directory: root, maxObjects: 1 });
  await assert.rejects(limited.list(), isSafeError);
});

function fakeS3() {
  const objects = new Map<string, Buffer>();
  const calls: any[] = [];
  const client: EvidenceS3Transport = { async send(command, options) {
    calls.push(command);
    assert.ok(options?.abortSignal);
    const input = command.input as any;
    if (command instanceof PutObjectCommand) {
      assert.equal(input.IfNoneMatch, "*");
      assert.equal(input.ContentType, "application/octet-stream");
      assert.equal(input.CacheControl, "no-store");
      assert.equal(input.ACL, undefined);
      if (objects.has(input.Key)) throw { name: "PreconditionFailed", $metadata: { httpStatusCode: 412 } };
      objects.set(input.Key, Buffer.from(input.Body)); return {};
    }
    if (command instanceof GetObjectCommand) {
      const bytes = objects.get(input.Key);
      if (!bytes) throw { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } };
      return { ContentLength: bytes.length, Body: Readable.from([bytes.subarray(0, 3), bytes.subarray(3)]) };
    }
    if (command instanceof DeleteObjectCommand) { objects.delete(input.Key); return {}; }
    if (command instanceof ListObjectsV2Command) {
      const all = [...objects.keys()].filter(item => item.startsWith(input.Prefix)).sort();
      const offset = Number(input.ContinuationToken ?? 0), selected = all.slice(offset, offset + 1);
      return { Contents: selected.map(Key => ({ Key })), IsTruncated: offset + 1 < all.length,
        ...(offset + 1 < all.length ? { NextContinuationToken: String(offset + 1) } : {}) };
    }
    throw new Error("Unknown synthetic command");
  } };
  return { objects, calls, client };
}
const s3Options = { bucket: "synthetic-private-evidence", prefix: "restricted/synthetic-installation", endpoint: "https://s3.invalid", region: "us-east-1" };

test("S3 contract uses conditional writes, private ciphertext metadata, bounded reads and complete pagination", async () => {
  const mock = fakeS3(), store = new S3EvidenceObjectStore({ ...s3Options, client: mock.client });
  const object = key(), another = key("tombstone"), bytes = randomBytes(1024);
  assert.equal(await store.putIfAbsent(object, bytes), true);
  assert.equal(await store.putIfAbsent(object, Buffer.from("replacement")), false);
  assert.deepEqual(await store.get(object), bytes);
  assert.equal(await store.putIfAbsent(another, Buffer.from("tombstone")), true);
  assert.deepEqual(await store.list(), [object, another].sort());
  await store.delete(object); await store.delete(object);
  assert.equal(await store.get(object), null);
  assert.deepEqual(await store.list(), [another]);
  assert.equal(new S3EvidenceObjectStore({ ...s3Options, client: mock.client }).fingerprint, store.fingerprint);
  assert.notEqual(new S3EvidenceObjectStore({ ...s3Options, prefix: "restricted/other", client: mock.client }).fingerprint, store.fingerprint);
  assert.ok(mock.calls.every(command => (command.input.Key ?? command.input.Prefix).startsWith(`${s3Options.prefix}/eligibility/`)));
});

test("S3 invalid identity or size makes no service call; configuration has no implicit credentials or insecure remote endpoint", async () => {
  const mock = fakeS3(), store = new S3EvidenceObjectStore({ ...s3Options, client: mock.client });
  await assert.rejects(store.putIfAbsent("uploads/not-evidence", Buffer.from("ciphertext")), isSafeError);
  await assert.rejects(store.get("../other-installation"), isSafeError);
  await assert.rejects(store.delete("/absolute"), isSafeError);
  await assert.rejects(store.putIfAbsent(key(), Buffer.alloc(MAX_ENVELOPE_BYTES + 1)), isSafeError);
  assert.equal(mock.calls.length, 0);
  assert.throws(() => new S3EvidenceObjectStore(s3Options), isSafeError);
  assert.throws(() => new S3EvidenceObjectStore({ ...s3Options, endpoint: "http://s3.invalid", client: mock.client, allowInsecureLoopback: true }), isSafeError);
  assert.throws(() => new S3EvidenceObjectStore({ ...s3Options, prefix: "../other", client: mock.client }), isSafeError);
  assert.throws(() => new S3EvidenceObjectStore({ ...s3Options, prefix: "uploads", client: mock.client }), isSafeError);
});

test("S3 conditional conflict, outage and missing bucket never masquerade as object absence or success", async () => {
  for (const failure of [
    { name: "ConditionalRequestConflict", $metadata: { httpStatusCode: 409 } },
    { name: "NoSuchBucket", $metadata: { httpStatusCode: 404 } },
    { name: "AccessDenied", $metadata: { httpStatusCode: 403 } },
    new Error("secret-fixture provider credential and https://s3.invalid failed"),
  ]) {
    const store = new S3EvidenceObjectStore({ ...s3Options, client: { async send() { throw failure; } } });
    await assert.rejects(store.putIfAbsent(key(), Buffer.from("ciphertext")), isSafeError);
    await assert.rejects(store.get(key()), isSafeError);
    await assert.rejects(store.delete(key()), isSafeError);
    await assert.rejects(store.list(), isSafeError);
  }
});

test("S3 bounds streamed ciphertext even when ContentLength lies or is absent", async () => {
  for (const response of [
    () => ({ ContentLength: MAX_ENVELOPE_BYTES + 1, Body: Readable.from([Buffer.from("x")]) }),
    () => ({ ContentLength: 2, Body: Readable.from([Buffer.from("only-one"), Buffer.from("extra")]) }),
    () => ({ Body: Readable.from([Buffer.alloc(MAX_ENVELOPE_BYTES), Buffer.from("extra")]) }),
    () => ({ ContentLength: 3, Body: Readable.from([Buffer.from("x")]) }),
    () => ({ Body: Readable.from([]) }),
  ]) {
    const result = response();
    const store = new S3EvidenceObjectStore({ ...s3Options, client: { async send() { return result; } } });
    await assert.rejects(store.get(key()), isSafeError);
    assert.equal(result.Body.destroyed, true);
  }
});

test("S3 request and stalled-body timeouts abort with sanitized failures", async () => {
  let aborted = false;
  const never = new S3EvidenceObjectStore({ ...s3Options, timeoutMs: 15, client: { async send(_command, options) {
    options?.abortSignal?.addEventListener("abort", () => { aborted = true; });
    return new Promise(() => {});
  } } });
  await assert.rejects(never.putIfAbsent(key(), Buffer.from("ciphertext")), isSafeError);
  assert.equal(aborted, true);
  const body = new PassThrough();
  const stalled = new S3EvidenceObjectStore({ ...s3Options, timeoutMs: 15, client: { async send() { return { Body: body }; } } });
  await assert.rejects(stalled.get(key()), isSafeError);
  assert.equal(body.destroyed, true);
});

test("S3 malformed or over-bound pagination cannot produce a partial successful inventory", async () => {
  const object = `${s3Options.prefix}/${key()}`;
  for (const response of [
    {},
    { Contents: [{ Key: object }], IsTruncated: true },
    { Contents: [{ Key: "another/namespace/object" }], IsTruncated: false },
    { Contents: [{ Key: object }, { Key: `${s3Options.prefix}/${key()}` }], IsTruncated: false },
  ]) {
    const store = new S3EvidenceObjectStore({ ...s3Options, maxObjects: 1, client: { async send() { return response; } } });
    await assert.rejects(store.list(), isSafeError);
  }
  const repeating = new S3EvidenceObjectStore({ ...s3Options, client: { async send() { return { Contents: [], IsTruncated: true, NextContinuationToken: "same" }; } } });
  await assert.rejects(repeating.list(), isSafeError);
});
