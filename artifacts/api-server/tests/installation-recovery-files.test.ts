import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash, randomBytes, randomUUID} from "node:crypto";
import {chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {PoolClient} from "pg";
import {captureInstallationFiles, inspectInstallationFiles, installationFilesStateSha256,
  prepareInstallationFiles, MAX_INSTALLATION_CONFIG_BYTES, MAX_INSTALLATION_FILES,
  MAX_INSTALLATION_MEDIA_BYTES} from "../src/platform/installation-recovery-files";

const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
async function fixture(fn: (f: any) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "fcep-installation-files-")), filesKey = randomBytes(32);
  const mediaRoot = join(root, "source-media"), privateRoot = join(root, "source-private"), bundleDirectory = join(root, "bundle");
  try {
    await mkdir(mediaRoot, {mode: 0o700}); await mkdir(privateRoot, {mode: 0o700});
    const mediaId = randomUUID(), objectId = randomUUID(), media = Buffer.from("synthetic ready media - private-by-default");
    const installation = Buffer.from(JSON.stringify({name: "Example community", contactEmail: "operator@example.invalid"}));
    const prelaunch = Buffer.from(JSON.stringify({openingNotBefore: "2030-01-01T00:00:00.000Z"}));
    await writeFile(join(mediaRoot, objectId), media, {mode: 0o644});
    await writeFile(join(privateRoot, "installation.json"), installation, {mode: 0o600});
    await writeFile(join(privateRoot, "prelaunch.json"), prelaunch, {mode: 0o600});
    const rows = [{id: mediaId, storage_key: "validated/" + objectId, content_type: "image/png"}];
    const queries: string[] = [], client = {async query(sql: string) {
      queries.push(sql); assert.equal(sql, "SELECT id,storage_key,content_type FROM media WHERE status='ready' ORDER BY id LIMIT 10001");
      return {rows: rows.map(row => ({...row}))};
    }} as unknown as Pick<PoolClient, "query">;
    const databaseReceiptMac = randomBytes(32).toString("hex");
    const options = {client, mediaRoot, privateRoot, bundleDirectory, filesKey, databaseReceiptMac};
    await fn({root, rows, queries, client, mediaId, objectId, media, installation, prelaunch, mediaRoot, privateRoot,
      bundleDirectory, filesKey, databaseReceiptMac, options, output: () => ({client, mediaRoot: join(root, "target-media"), privateRoot: join(root, "target-private")})});
  } finally { filesKey.fill(0); await rm(root, {recursive: true, force: true}); }
}

test("complete installation files encrypt, authenticate and restore ready media plus prelaunch configuration", async () => fixture(async f => {
  const before = await inspectInstallationFiles(f.options), captured = await captureInstallationFiles(f.options);
  assert.deepEqual(before, {stateSha256: installationFilesStateSha256(captured.manifest), mediaFiles: 1, privateFiles: 2,
    bytes: f.media.length + f.installation.length + f.prelaunch.length});
  assert.equal(captured.manifestSha256, hash(await readFile(join(f.bundleDirectory, "manifest.json"))));
  assert.equal(captured.manifest.databaseReceiptMac, f.databaseReceiptMac);
  assert.deepEqual((await readdir(f.bundleDirectory)).sort(), ["00000000.enc", "00000001.enc", "00000002.enc", "manifest.json"]);
  for (const name of await readdir(f.bundleDirectory)) {
    assert.equal((await stat(join(f.bundleDirectory, name))).mode & 0o777, 0o400);
    if (name.endsWith(".enc")) { const data = await readFile(join(f.bundleDirectory, name));
      for (const plaintext of [f.media, f.installation, f.prelaunch]) assert.equal(data.includes(plaintext), false);
    }
  }
  const prepared = await prepareInstallationFiles(f.options), target = f.output();
  await assert.rejects(stat(target.mediaRoot), {code: "ENOENT"});
  const result = await prepared.restore(target);
  assert.deepEqual(result, {mediaFiles: 1, privateFiles: 2, bytes: before.bytes, activationAllowed: false});
  assert.deepEqual(await readFile(join(target.mediaRoot, f.objectId)), f.media);
  assert.deepEqual(await readFile(join(target.privateRoot, "installation.json")), f.installation);
  assert.deepEqual(await readFile(join(target.privateRoot, "prelaunch.json")), f.prelaunch);
  assert.equal((await stat(join(target.mediaRoot, f.objectId))).mode & 0o777, 0o600);
  assert.equal((await stat(target.privateRoot)).mode & 0o777, 0o700);
  await assert.rejects(prepared.restore(target));
  assert.deepEqual(await readFile(join(target.mediaRoot, f.objectId)), f.media);
}));

test("semantic state is stable across random encrypted captures and detects media/configuration changes", async () => fixture(async f => {
  const one = await captureInstallationFiles(f.options);
  const two = await captureInstallationFiles({...f.options, bundleDirectory: join(f.root, "second-bundle"), databaseReceiptMac: "b".repeat(64)});
  assert.notEqual(one.manifestSha256, two.manifestSha256);
  assert.notEqual(one.manifest.salt, two.manifest.salt);
  assert.equal(installationFilesStateSha256(one.manifest), installationFilesStateSha256(two.manifest));
  const original = (await inspectInstallationFiles(f.options)).stateSha256;
  await writeFile(join(f.privateRoot, "prelaunch.json"), '{"openingNotBefore":"2031-01-01T00:00:00.000Z"}', {mode: 0o600});
  assert.notEqual((await inspectInstallationFiles(f.options)).stateSha256, original);
  await writeFile(join(f.privateRoot, "prelaunch.json"), f.prelaunch, {mode: 0o600});
  await writeFile(join(f.mediaRoot, f.objectId), Buffer.from("changed ready media"), {mode: 0o600});
  assert.notEqual((await inspectInstallationFiles(f.options)).stateSha256, original);
}));

test("wrong files key, wrong database binding, altered inventory and late ciphertext damage fail before targets exist", async () => fixture(async f => {
  await captureInstallationFiles(f.options);
  await assert.rejects(prepareInstallationFiles({...f.options, filesKey: randomBytes(32)}));
  await assert.rejects(prepareInstallationFiles({...f.options, databaseReceiptMac: "f".repeat(64)}));
  const manifestPath = join(f.bundleDirectory, "manifest.json"), saved = await readFile(manifestPath);
  const altered = JSON.parse(saved.toString()); altered.files[0].sha256 = "f".repeat(64);
  await chmod(manifestPath, 0o600); await writeFile(manifestPath, JSON.stringify(altered) + "\n");
  await assert.rejects(prepareInstallationFiles(f.options));
  await writeFile(manifestPath, saved); await chmod(manifestPath, 0o400);
  const prepared = await prepareInstallationFiles(f.options), target = f.output();
  const last = join(f.bundleDirectory, "00000002.enc"), bytes = await readFile(last); bytes[bytes.length - 1] ^= 1;
  await chmod(last, 0o600); await writeFile(last, bytes); await chmod(last, 0o400);
  await assert.rejects(prepared.restore(target));
  await assert.rejects(stat(target.mediaRoot), {code: "ENOENT"});
  await assert.rejects(stat(target.privateRoot), {code: "ENOENT"});
}));

test("missing, extra and linked encrypted files are not accepted as a complete bundle", async () => fixture(async f => {
  await captureInstallationFiles(f.options);
  const name = join(f.bundleDirectory, "00000000.enc"), saved = await readFile(name);
  await rm(name); await assert.rejects(prepareInstallationFiles(f.options));
  await writeFile(name, saved, {mode: 0o400});
  await writeFile(join(f.bundleDirectory, "extra.enc"), saved, {mode: 0o400});
  await assert.rejects(prepareInstallationFiles(f.options)); await rm(join(f.bundleDirectory, "extra.enc"));
  const outside = join(f.root, "encrypted-copy"); await writeFile(outside, saved, {mode: 0o400});
  await rm(name); await symlink(outside, name); await assert.rejects(prepareInstallationFiles(f.options));
  await rm(name); await link(outside, name); await assert.rejects(prepareInstallationFiles(f.options));
}));

test("restored media graph must match exactly before output directories or bytes are created", async () => fixture(async f => {
  await captureInstallationFiles(f.options); const prepared = await prepareInstallationFiles(f.options), target = f.output();
  f.rows[0].storage_key = "validated/" + randomUUID();
  await assert.rejects(prepared.restore(target)); await assert.rejects(stat(target.mediaRoot), {code: "ENOENT"});
  f.rows.splice(0); await assert.rejects(prepared.restore(target)); await assert.rejects(stat(target.privateRoot), {code: "ENOENT"});
}));

test("file substitution after the global preflight is authenticated at use and never writes corrupt plaintext", async () => fixture(async f => {
  await captureInstallationFiles(f.options); const prepared = await prepareInstallationFiles(f.options), target = f.output();
  const originalClient = target.client;
  target.client = {async query(sql: string) {
    const result = await originalClient.query(sql);
    const first = join(f.bundleDirectory, "00000000.enc"), bytes = await readFile(first); bytes[bytes.length - 1] ^= 1;
    await chmod(first, 0o600); await writeFile(first, bytes); await chmod(first, 0o400);
    return result;
  }};
  await assert.rejects(prepared.restore(target));
  assert.deepEqual(await readdir(target.mediaRoot), []);
  assert.deepEqual(await readdir(target.privateRoot), []);
}));

test("caller edits to returned metadata cannot change signed file purpose or restore destination", async () => fixture(async f => {
  await captureInstallationFiles(f.options); const prepared = await prepareInstallationFiles(f.options), target = f.output();
  const exposed: any = prepared.manifest.files[0];
  exposed.kind = "private"; exposed.name = "../escaped"; exposed.storageKey = "validated/../escaped";
  const result = await prepared.restore(target);
  assert.equal(result.mediaFiles, 1); assert.equal(result.privateFiles, 2);
  assert.deepEqual(await readFile(join(target.mediaRoot, f.objectId)), f.media);
  await assert.rejects(stat(join(f.root, "escaped")), {code: "ENOENT"});
}));

test("unknown private configuration, source links and group-writable sources are refused without plaintext export", async () => fixture(async f => {
  await writeFile(join(f.privateRoot, ".env"), "SYNTHETIC-NOT-A-CREDENTIAL", {mode: 0o600});
  await assert.rejects(inspectInstallationFiles(f.options)); await assert.rejects(captureInstallationFiles(f.options));
  assert.deepEqual(await readdir(f.bundleDirectory), []);
  await rm(join(f.privateRoot, ".env"));
  const mediaPath = join(f.mediaRoot, f.objectId), alias = join(f.root, "source-alias");
  await link(mediaPath, alias); await assert.rejects(inspectInstallationFiles(f.options)); await rm(alias);
  await chmod(mediaPath, 0o660); await assert.rejects(inspectInstallationFiles(f.options));
  await chmod(mediaPath, 0o644); assert.ok((await inspectInstallationFiles(f.options)).stateSha256);
  const privatePath = join(f.privateRoot, "prelaunch.json"), other = join(f.root, "private-copy");
  await writeFile(other, f.prelaunch, {mode: 0o600}); await rm(privatePath); await symlink(other, privatePath);
  await assert.rejects(inspectInstallationFiles(f.options));
}));

test("existing, overlapping or shared target paths are refused and existing bytes preserved", async () => fixture(async f => {
  await captureInstallationFiles(f.options); const prepared = await prepareInstallationFiles(f.options), target = f.output();
  await mkdir(target.mediaRoot, {mode: 0o700}); await writeFile(join(target.mediaRoot, "sentinel"), "preserve", {mode: 0o600});
  await assert.rejects(prepared.restore(target)); assert.equal(await readFile(join(target.mediaRoot, "sentinel"), "utf8"), "preserve");
  await assert.rejects(prepared.restore({...target, mediaRoot: join(f.bundleDirectory, "nested")}));
  await assert.rejects(prepared.restore({...target, mediaRoot: join(f.root, "new-media"), privateRoot: join(f.root, "new-media")}));
  const shared = join(f.root, "shared"); await mkdir(shared, {mode: 0o755}); await chmod(shared, 0o755);
  await assert.rejects(prepared.restore({...target, mediaRoot: join(shared, "media")}));
  await assert.rejects(captureInstallationFiles(f.options));
}));

test("per-file and inventory count bounds fail closed", async () => fixture(async f => {
  await writeFile(join(f.mediaRoot, f.objectId), Buffer.alloc(MAX_INSTALLATION_MEDIA_BYTES + 1), {mode: 0o600});
  await assert.rejects(inspectInstallationFiles(f.options));
  await writeFile(join(f.mediaRoot, f.objectId), f.media, {mode: 0o600});
  await writeFile(join(f.privateRoot, "content.json"), Buffer.alloc(MAX_INSTALLATION_CONFIG_BYTES + 1), {mode: 0o600});
  await assert.rejects(inspectInstallationFiles(f.options)); await rm(join(f.privateRoot, "content.json"));
  const oversizedClient = {async query() { return {rows: Array.from({length: MAX_INSTALLATION_FILES + 1}, () => f.rows[0])}; }} as unknown as Pick<PoolClient, "query">;
  await assert.rejects(inspectInstallationFiles({...f.options, client: oversizedClient}));
  const duplicateClient = {async query() { return {rows: [f.rows[0], f.rows[0]]}; }} as unknown as Pick<PoolClient, "query">;
  await assert.rejects(inspectInstallationFiles({...f.options, client: duplicateClient}));
}));

test("cancelled preflight writes nothing and an empty installation has an authenticated complete file inventory", async () => fixture(async f => {
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(inspectInstallationFiles({...f.options, signal: aborted.signal}));
  f.rows.splice(0); await rm(join(f.privateRoot, "installation.json")); await rm(join(f.privateRoot, "prelaunch.json"));
  const captured = await captureInstallationFiles(f.options); assert.equal(captured.manifest.totalBytes, 0);
  assert.deepEqual(captured.manifest.files, []);
  await assert.rejects(prepareInstallationFiles({...f.options, signal: aborted.signal}));
  const prepared = await prepareInstallationFiles(f.options), target = f.output();
  assert.deepEqual(await prepared.restore(target), {mediaFiles: 0, privateFiles: 0, bytes: 0, activationAllowed: false});
  assert.deepEqual(await readdir(target.mediaRoot), []); assert.deepEqual(await readdir(target.privateRoot), []);
}));
