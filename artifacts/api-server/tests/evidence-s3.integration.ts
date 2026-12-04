/**
 * Opt-in REAL S3 protocol test. Not included by tests/*.test.ts.
 * Run only against an explicitly disposable loopback service, never an installed
 * application or a cloud account. All identities, images and keys are synthetic.
 * CI supplies a pinned vendor RustFS container; another isolated compatible
 * service can use the same runner. Passing does not certify production storage.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import sharp from "sharp";
import {
  S3Client, CreateBucketCommand, HeadBucketCommand, DeleteBucketCommand,
  PutObjectCommand, ListObjectsV2Command, DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { S3EvidenceObjectStore } from "../src/platform/restricted-evidence/s3-store";
import { EvidenceVault } from "../src/platform/restricted-evidence/vault";
import { EvidenceStorageError, type EvidenceContext, type EvidenceKeyring } from "../src/platform/restricted-evidence/contracts";

function configuration() {
  assert.equal(process.env.NODE_ENV, "test", "The real S3 integration runner requires NODE_ENV=test.");
  assert.equal(process.env.EVIDENCE_S3_TEST_CONFIRMATION, "DISPOSABLE LOOPBACK STORAGE ONLY", "Explicit disposable S3 test confirmation is required.");
  assert.equal(process.env.ALLOW_EXTERNAL_DELIVERY, "false", "External delivery must be disabled.");
  assert.equal(process.env.ALLOW_PAYMENTS, "false", "Payments must be disabled.");
  for (const name of ["DATABASE_URL", "PRIVATE_OBJECT_DIR", "S3_BUCKET", "EVIDENCE_S3_BUCKET", "EVIDENCE_STORAGE_BACKEND"])
    assert.ok(!process.env[name], "Do not run this fixture with installed application configuration.");
  let endpoint: URL;
  try { endpoint = new URL(process.env.EVIDENCE_S3_TEST_ENDPOINT || ""); }
  catch { throw Error("Supply an explicit disposable loopback S3 test endpoint."); }
  assert.ok(endpoint.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(endpoint.hostname) &&
    Number(endpoint.port) >= 1024 && Number(endpoint.port) <= 65535 && endpoint.pathname === "/" &&
    !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash,
  "Only a literal loopback HTTP endpoint on an unprivileged port is accepted.");
  const accessKeyId = process.env.EVIDENCE_S3_TEST_ACCESS_KEY || "", secretAccessKey = process.env.EVIDENCE_S3_TEST_SECRET_KEY || "";
  assert.match(accessKeyId, /^fsevidencetest[a-f0-9]{16}$/, "Use newly generated fixture credentials, not an installed account.");
  assert.match(secretAccessKey, /^[a-f0-9]{64}$/, "Use a newly generated 32-byte fixture secret.");
  return { endpoint: endpoint.origin, credentials: { accessKeyId, secretAccessKey } };
}
const errorCode = (...codes: string[]) => (error: unknown) => error instanceof EvidenceStorageError && codes.includes(error.code);
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

test("real isolated S3 protocol: encrypted evidence lifecycle, conditional writes and recovery", { timeout: 120_000 }, async t => {
  const config = configuration();
  const id = randomUUID(), bucket = `fs-evidence-test-${id}`, sourcePrefix = `synthetic/${id}/source`, targetPrefix = `synthetic/${id}/recovery`;
  const client = new S3Client({ ...config, region: "us-east-1", forcePathStyle: true, maxAttempts: 2 });
  const stores = [sourcePrefix, targetPrefix].map(prefix => new S3EvidenceObjectStore({ ...config, region: "us-east-1",
    bucket, prefix, forcePathStyle: true, allowInsecureLoopback: true, client, timeoutMs: 10_000 }));
  const [sourceStore, targetStore] = stores;
  const allowedSourceIds = new Set<string>();
  const newContext = (bytes: Buffer, expiresAt = new Date(Date.now() + 3_600_000).toISOString()): EvidenceContext => {
    const sourceId = randomUUID(); allowedSourceIds.add(sourceId);
    return { sourceId, applicationId: randomUUID(), subjectId: "synthetic_protocol_applicant", contentType: "image/png", expectedSize: bytes.length, expiresAt };
  };
  const sourceKey = (context: EvidenceContext, phase = "sealed") => `eligibility/${context.sourceId}/${phase}`;
  const allowedKey = (key: string): boolean => [sourcePrefix, targetPrefix].some(prefix => {
    if (!key.startsWith(`${prefix}/eligibility/`)) return false;
    const parts = key.slice(prefix.length + 1).split("/");
    return parts.length === 3 && parts[0] === "eligibility" && allowedSourceIds.has(parts[1]) && ["incoming", "sealed", "tombstone"].includes(parts[2]);
  });
  const keyOne = randomBytes(32), keyTwo = randomBytes(32);
  const keys: EvidenceKeyring = { activeKeyId: "synthetic-one", keys: new Map([["synthetic-one", keyOne], ["synthetic-two", keyTwo]]), revokedKeyIds: new Set() };
  const source = new EvidenceVault(sourceStore, async () => keys);
  const recovery = new EvidenceVault(targetStore, async () => ({ ...keys, activeKeyId: "synthetic-two" }));
  const image = await sharp({ create: { width: 24, height: 24, channels: 3, background: "purple" } })
    .withMetadata({ exif: { IFD0: { Artist: "synthetic_private_metadata" } } }).png().toBuffer();
  let created = false;
  const send = <T>(command: T) => client.send(command as any, { abortSignal: AbortSignal.timeout(10_000) }) as Promise<any>;
  try {
    let absent = false;
    try { await send(new HeadBucketCommand({ Bucket: bucket })); }
    catch (error: any) { if (error?.$metadata?.httpStatusCode === 404) absent = true; else throw error; }
    assert.ok(absent, "Refusing an existing or unverifiable bucket; nothing was changed or scheduled for cleanup.");
    await send(new CreateBucketCommand({ Bucket: bucket }));
    created = true; // Cleanup is permitted only after our fresh random bucket creation succeeded.
    const initial = await send(new ListObjectsV2Command({ Bucket: bucket, MaxKeys: 1 }));
    assert.equal((initial.Contents || []).length, 0, "The newly created fixture bucket is unexpectedly populated.");
    assert.equal(initial.IsTruncated, false, "The fresh fixture inventory could not be verified.");

    await t.test("actual conditional PUT rejects overwrite and gives one concurrent winner", async () => {
      const c = newContext(image), key = sourceKey(c);
      assert.equal(await sourceStore.putIfAbsent(key, Buffer.from("synthetic-ciphertext-one")), true);
      assert.equal(await sourceStore.putIfAbsent(key, Buffer.from("replacement-must-be-refused")), false);
      assert.equal((await sourceStore.get(key))?.toString(), "synthetic-ciphertext-one");
      const race = newContext(image), raceKey = sourceKey(race), payloads = ["synthetic-a", "synthetic-b", "synthetic-c"];
      const outcomes = await Promise.all(payloads.map(bytes => sourceStore.putIfAbsent(raceKey, Buffer.from(bytes))));
      assert.equal(outcomes.filter(Boolean).length, 1);
      assert.equal((await sourceStore.get(raceKey))?.toString(), payloads[outcomes.indexOf(true)]);
    });

    await t.test("actual upload, immutable seal, retry and private read preserve encrypted bytes", async () => {
      const c = newContext(image), uploaded = await source.upload(c, image);
      const incoming = (await sourceStore.get(sourceKey(c, "incoming")))!;
      assert.equal(incoming.includes(image), false);
      assert.equal(incoming.toString().includes(c.subjectId), false);
      const sealed = await source.seal(c);
      assert.equal(sealed.sha256, uploaded.sha256);
      assert.equal(await sourceStore.get(sourceKey(c, "incoming")), null);
      assert.deepEqual(await source.seal(c), sealed);
      const plain = await source.read(sourceKey(c), c);
      assert.equal(hash(plain), sealed.sha256);
      assert.equal((await sharp(plain).metadata()).exif, undefined);
      await assert.rejects(source.upload(c, image), errorCode("conflict"));
    });

    await t.test("actual stored ciphertext tampering and another case context are denied", async () => {
      const c = newContext(image), key = sourceKey(c);
      await source.upload(c, image); await source.seal(c);
      await assert.rejects(source.read(key, { ...c, subjectId: "unrelated_synthetic_applicant" }), errorCode("integrity"));
      const original = (await sourceStore.get(key))!, value = JSON.parse(original.toString());
      const ciphertext = Buffer.from(value.content.data, "base64"); ciphertext[0] ^= 1; value.content.data = ciphertext.toString("base64");
      const fullKey = `${sourcePrefix}/${key}`; assert.ok(allowedKey(fullKey));
      // Explicit corruption of ONE owned synthetic object, never an installed service.
      await send(new PutObjectCommand({ Bucket: bucket, Key: fullKey, Body: Buffer.from(JSON.stringify(value)), ContentType: "application/octet-stream" }));
      await assert.rejects(source.read(key, c), errorCode("integrity"));
      await send(new PutObjectCommand({ Bucket: bucket, Key: fullKey, Body: original, ContentType: "application/octet-stream" }));
      assert.ok((await source.read(key, c)).length > 0);
    });

    await t.test("actual ciphertext export restores into a different namespace and wrapping key without overwrite", async () => {
      const c = newContext(image), key = sourceKey(c);
      await source.upload(c, image); await source.seal(c);
      const exported = await source.exportSealed(key, c);
      await recovery.verifyExportSealed(key, exported, c, source.fingerprint);
      await recovery.restoreSealed(key, exported, c, source.fingerprint);
      assert.deepEqual(await recovery.read(key, c), await source.read(key, c));
      const restored = (await targetStore.get(key))!;
      assert.notDeepEqual(restored, exported);
      assert.equal(JSON.parse(restored.toString()).header.keyId, "synthetic-two");
      await assert.rejects(recovery.restoreSealed(key, exported, c, source.fingerprint), errorCode("conflict"));
      assert.deepEqual(await targetStore.get(key), restored);
    });

    await t.test("actual deletion persists a tombstone that prevents reupload or read in a new vault instance", async () => {
      const c = newContext(image), key = sourceKey(c);
      await source.upload(c, image); await source.seal(c);
      await source.remove(key); await source.remove(key);
      assert.equal(await sourceStore.get(key), null);
      assert.ok(await sourceStore.get(sourceKey(c, "tombstone")));
      const reopened = new EvidenceVault(sourceStore, async () => keys);
      await assert.rejects(reopened.read(key, c), errorCode("deleted"));
      await assert.rejects(reopened.upload(c, image), errorCode("deleted"));
    });

    await t.test("actual ciphertext stays inaccessible after expiry and both namespace inventories are complete", async () => {
      let now = Date.now(); const c = newContext(image, new Date(now + 60_000).toISOString());
      const expiring = new EvidenceVault(sourceStore, async () => keys, () => now);
      await expiring.upload(c, image); await expiring.seal(c);
      now += 60_001;
      await assert.rejects(expiring.read(sourceKey(c), c), errorCode("expired"));
      await expiring.remove(sourceKey(c));
      for (const [index, store] of stores.entries()) {
        const keys = await store.list();
        assert.ok(keys.length > 0);
        assert.equal(new Set(keys).size, keys.length);
        const prefix = `${[sourcePrefix, targetPrefix][index]}/`;
        const actual = await send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 100 }));
        assert.equal(actual.IsTruncated, false);
        assert.deepEqual(keys, (actual.Contents || []).map((item: any) => item.Key.slice(prefix.length)).sort());
      }
    });
  } finally {
    try {
      if (created) {
        const objects: string[] = [], tokens = new Set<string>(); let token: string | undefined;
        do {
          const page = await send(new ListObjectsV2Command({ Bucket: bucket, MaxKeys: 100, ContinuationToken: token }));
          for (const item of page.Contents || []) {
            assert.ok(typeof item.Key === "string" && allowedKey(item.Key), "Cleanup refuses an object outside this test's confirmed synthetic identities.");
            objects.push(item.Key);
          }
          assert.ok(objects.length <= 100, "Cleanup safety bound exceeded.");
          token = page.IsTruncated ? page.NextContinuationToken : undefined;
          assert.ok(!page.IsTruncated || token, "Cleanup cannot certify an incomplete inventory.");
          if (token) {
            assert.ok(!tokens.has(token) && tokens.size < 100, "Cleanup refuses repeated or excessive pagination.");
            tokens.add(token);
          }
        } while (token);
        for (const Key of objects) await send(new DeleteObjectCommand({ Bucket: bucket, Key }));
        await send(new DeleteBucketCommand({ Bucket: bucket }));
      }
    } finally { client.destroy(); keyOne.fill(0); keyTwo.fill(0); }
  }
});
