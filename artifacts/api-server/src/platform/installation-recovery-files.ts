/** Explicit offline installation-file recovery. No runtime configuration,
 * providers, ordinary storage clients or ambient database connection imports.
 * The caller freezes writers and owns the supplied DB snapshot/client and keys.
 * Completed output remains quarantined until the separate recovery guard clears. */
import {constants} from "node:fs";
import {createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual} from "node:crypto";
import {link, lstat, open, readdir, realpath, unlink} from "node:fs/promises";
import {dirname, isAbsolute, join, resolve} from "node:path";
import type {PoolClient} from "pg";
import {z} from "zod";
import {createProtectedDirectory, publishProtectedJson, readProtectedBytes, requireSeparateRoots} from "./evidence-recovery-inputs";
import {protectedDirectory} from "./restricted-evidence-keyring";

const FORMAT = "fcep-installation-files/v1" as const;
const MAGIC = Buffer.from("FCEPF1\n");
const OVERHEAD = MAGIC.length + 12 + 16;
export const MAX_INSTALLATION_MEDIA_BYTES = 5 * 1024 * 1024;
export const MAX_INSTALLATION_CONFIG_BYTES = 8 * 1024 * 1024;
export const MAX_INSTALLATION_FILES = 10000;
export const MAX_INSTALLATION_TOTAL_BYTES = 1024 ** 3;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
/** This is intentionally explicit. Unknown configuration is refused rather
 * than silently excluded from a supposedly complete installation snapshot. */
export const INSTALLATION_PRIVATE_FILES = ["installation.json", "prelaunch.json", "content.json",
  "brand.svg", "brand.png", "brand.webp", "brand.jpg", "brand-footer.svg", "brand-footer.png",
  "brand-footer.webp", "brand-footer.jpg"] as const;
const uuid = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const mediaType = z.enum(["image/png", "image/jpeg", "image/webp", "application/pdf"]);
const mediaRowSchema = z.object({id: uuid, storage_key: z.string().regex(/^validated\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/),
  content_type: mediaType}).strict();
const cipherFields = {file: z.string().regex(/^\d{8}\.enc$/),
  ciphertextBytes: z.number().int().min(OVERHEAD + 1).max(MAX_INSTALLATION_CONFIG_BYTES + OVERHEAD), ciphertextSha256: hash};
const mediaEntrySchema = z.object({kind: z.literal("media"), id: uuid,
  storageKey: mediaRowSchema.shape.storage_key, contentType: mediaType,
  bytes: z.number().int().min(1).max(MAX_INSTALLATION_MEDIA_BYTES), sha256: hash, ...cipherFields}).strict();
const privateEntrySchema = z.object({kind: z.literal("private"), name: z.enum(INSTALLATION_PRIVATE_FILES),
  bytes: z.number().int().min(1).max(MAX_INSTALLATION_CONFIG_BYTES), sha256: hash, ...cipherFields}).strict();
const entrySchema = z.discriminatedUnion("kind", [mediaEntrySchema, privateEntrySchema]);
export const installationFilesManifestSchema = z.object({format: z.literal(FORMAT), salt: hash,
  databaseReceiptMac: hash, files: z.array(entrySchema).max(MAX_INSTALLATION_FILES),
  totalBytes: z.number().int().min(0).max(MAX_INSTALLATION_TOTAL_BYTES), mac: hash}).strict();
export type InstallationFilesManifest = z.infer<typeof installationFilesManifestSchema>;
type Entry = InstallationFilesManifest["files"][number];
type PlainEntry = {kind: "media"; id: string; storageKey: string; contentType: z.infer<typeof mediaType>; bytes: number; sha256: string}
  | {kind: "private"; name: typeof INSTALLATION_PRIVATE_FILES[number]; bytes: number; sha256: string};
type Client = Pick<PoolClient, "query">;
type SourceOptions = {client: Client; mediaRoot: string; privateRoot: string; signal?: AbortSignal};
type BundleOptions = {bundleDirectory: string; filesKey: Buffer; databaseReceiptMac: string; signal?: AbortSignal};
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
function refuse(): never { throw Error("Installation recovery files unavailable or invalid"); }
function cancelled(signal?: AbortSignal) { if (signal?.aborted) throw Error("Installation file recovery cancelled"); }
function path(value: string) {
  if (!isAbsolute(value) || resolve(value) !== value || value === "/" || /[\x00-\x1f\x7f]/.test(value)) refuse();
  return value;
}
function key(value: Buffer) { if (!Buffer.isBuffer(value) || value.length !== 32) refuse(); }
function semantic(entry: PlainEntry | Entry): PlainEntry {
  return entry.kind === "media" ? {kind: "media", id: entry.id, storageKey: entry.storageKey,
    contentType: entry.contentType, bytes: entry.bytes, sha256: entry.sha256}
    : {kind: "private", name: entry.name, bytes: entry.bytes, sha256: entry.sha256};
}
function identity(entry: PlainEntry | Entry) { return entry.kind + ":" + (entry.kind === "media" ? entry.id : entry.name); }
function semanticDigest(entries: readonly (PlainEntry | Entry)[]) {
  return digest(JSON.stringify(entries.map(semantic).sort((a, b) => identity(a).localeCompare(identity(b), "en"))));
}
/** Stable plaintext state, excluding random encryption and DB receipt binding.
 * Call on an already authenticated/prepared or freshly captured manifest. */
export function installationFilesStateSha256(manifest: InstallationFilesManifest) {
  const parsed = installationFilesManifestSchema.parse(manifest);
  validateInventory(parsed);
  return semanticDigest(parsed.files);
}
async function prospectiveDirectory(directory: string) {
  path(directory); await protectedDirectory(dirname(directory));
  try { await lstat(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  refuse();
}
/** Source media was historically written with 0644 under a private 0700 root.
 * Permit read bits there, never links, executables or group/world writes. */
async function readSource(file: string, maxBytes: number) {
  path(file); await protectedDirectory(dirname(file));
  const h = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await h.stat({bigint: true}), mode = Number(before.mode & 0o777n);
    if (!before.isFile() || before.nlink !== 1n || before.uid !== BigInt(process.getuid!()) ||
        !(mode & 0o400) || (mode & ~0o644) !== 0 || before.size < 1n || before.size > BigInt(maxBytes) || await realpath(file) !== file) refuse();
    const raw = Buffer.alloc(Number(before.size) + 1);
    try {
      let offset = 0;
      while (offset < raw.length) { const r = await h.read(raw, offset, raw.length - offset, offset); if (!r.bytesRead) break; offset += r.bytesRead; }
      const after = await h.stat({bigint: true}), named = await lstat(file, {bigint: true});
      for (const item of [after, named]) if (!item.isFile() || item.dev !== before.dev || item.ino !== before.ino ||
          item.size !== before.size || item.mtimeNs !== before.mtimeNs || item.ctimeNs !== before.ctimeNs ||
          item.mode !== before.mode || item.nlink !== before.nlink || item.uid !== before.uid) refuse();
      if (offset !== Number(before.size)) refuse();
      return Buffer.from(raw.subarray(0, offset));
    } finally { raw.fill(0); }
  } finally { await h.close(); }
}
async function readyMedia(client: Client) {
  const result = await client.query("SELECT id,storage_key,content_type FROM media WHERE status='ready' ORDER BY id LIMIT 10001");
  if (result.rows.length > MAX_INSTALLATION_FILES) refuse();
  const rows = result.rows.map(row => mediaRowSchema.parse(row));
  if (new Set(rows.map(row => row.id)).size !== rows.length || new Set(rows.map(row => row.storage_key)).size !== rows.length) refuse();
  return rows.sort((a, b) => a.id.localeCompare(b.id, "en"));
}
async function sourceInventory(options: SourceOptions, visit?: (entry: PlainEntry, bytes: Buffer) => Promise<void>) {
  const {client, mediaRoot, privateRoot, signal} = options;
  path(mediaRoot); path(privateRoot); requireSeparateRoots([mediaRoot, privateRoot]);
  await protectedDirectory(mediaRoot); await protectedDirectory(privateRoot); cancelled(signal);
  const media = await readyMedia(client), names = (await readdir(privateRoot)).sort();
  if (names.some(name => !(INSTALLATION_PRIVATE_FILES as readonly string[]).includes(name)) || media.length + names.length > MAX_INSTALLATION_FILES) refuse();
  const entries: PlainEntry[] = []; let totalBytes = 0;
  const consume = async (file: string, max: number, metadata: Omit<Extract<PlainEntry, {kind: "media"}>, "bytes" | "sha256"> | Omit<Extract<PlainEntry, {kind: "private"}>, "bytes" | "sha256">) => {
    cancelled(signal); const bytes = await readSource(file, max);
    try {
      totalBytes += bytes.length; if (totalBytes > MAX_INSTALLATION_TOTAL_BYTES) refuse();
      const entry = {...metadata, bytes: bytes.length, sha256: digest(bytes)} as PlainEntry;
      entries.push(entry); await visit?.(entry, bytes); cancelled(signal);
    } finally { bytes.fill(0); }
  };
  for (const row of media) await consume(join(mediaRoot, row.storage_key.slice("validated/".length)), MAX_INSTALLATION_MEDIA_BYTES,
    {kind: "media", id: row.id, storageKey: row.storage_key, contentType: row.content_type});
  for (const name of names) await consume(join(privateRoot, name), MAX_INSTALLATION_CONFIG_BYTES,
    {kind: "private", name: name as typeof INSTALLATION_PRIVATE_FILES[number]});
  // Catch a changed file set or media graph while a supposedly frozen source
  // was read. Full-state authority remains the separate caller's requirement.
  if (JSON.stringify(names) !== JSON.stringify((await readdir(privateRoot)).sort()) || JSON.stringify(media) !== JSON.stringify(await readyMedia(client))) refuse();
  return {entries, totalBytes, mediaFiles: media.length, privateFiles: names.length};
}
export async function inspectInstallationFiles(options: SourceOptions) {
  const state = await sourceInventory(options);
  return {stateSha256: semanticDigest(state.entries), mediaFiles: state.mediaFiles, privateFiles: state.privateFiles, bytes: state.totalBytes};
}
function derivedKey(filesKey: Buffer, salt: string, databaseReceiptMac: string, purpose: string, entry?: PlainEntry) {
  key(filesKey); hash.parse(salt); hash.parse(databaseReceiptMac);
  return Buffer.from(hkdfSync("sha256", filesKey, Buffer.from(salt, "hex"),
    Buffer.from(JSON.stringify([FORMAT, databaseReceiptMac, purpose, entry ?? null])), 32));
}
function sealFile(bytes: Buffer, entry: PlainEntry, filesKey: Buffer, salt: string, databaseReceiptMac: string) {
  const derived = derivedKey(filesKey, salt, databaseReceiptMac, "file", entry), iv = randomBytes(12);
  try {
    const cipher = createCipheriv("aes-256-gcm", derived, iv);
    cipher.setAAD(Buffer.from(JSON.stringify([FORMAT, databaseReceiptMac, entry])));
    return Buffer.concat([MAGIC, iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
  } finally { derived.fill(0); }
}
function openFile(encrypted: Buffer, entry: Entry, filesKey: Buffer, salt: string, databaseReceiptMac: string) {
  if (encrypted.length !== entry.ciphertextBytes || encrypted.length !== entry.bytes + OVERHEAD ||
      digest(encrypted) !== entry.ciphertextSha256 || !encrypted.subarray(0, MAGIC.length).equals(MAGIC)) refuse();
  const plainEntry = semantic(entry), derived = derivedKey(filesKey, salt, databaseReceiptMac, "file", plainEntry);
  let prefix: Buffer | undefined, suffix: Buffer | undefined, plain: Buffer | undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", derived, encrypted.subarray(MAGIC.length, MAGIC.length + 12));
    decipher.setAAD(Buffer.from(JSON.stringify([FORMAT, databaseReceiptMac, plainEntry])));
    decipher.setAuthTag(encrypted.subarray(encrypted.length - 16));
    prefix = decipher.update(encrypted.subarray(MAGIC.length + 12, encrypted.length - 16)); suffix = decipher.final();
    plain = Buffer.concat([prefix, suffix]);
    if (plain.length !== entry.bytes || digest(plain) !== entry.sha256) refuse();
    const result = plain; plain = undefined; return result;
  } finally { derived.fill(0); prefix?.fill(0); suffix?.fill(0); plain?.fill(0); }
}
function signedPayload(manifest: Omit<InstallationFilesManifest, "mac">, filesKey: Buffer) {
  const derived = derivedKey(filesKey, manifest.salt, manifest.databaseReceiptMac, "manifest");
  try { return createHmac("sha256", derived).update(JSON.stringify(manifest)).digest("hex"); }
  finally { derived.fill(0); }
}
function validateInventory(manifest: InstallationFilesManifest) {
  if (manifest.files.reduce((n, entry) => n + entry.bytes, 0) !== manifest.totalBytes ||
      new Set(manifest.files.map(identity)).size !== manifest.files.length ||
      new Set(manifest.files.filter(e => e.kind === "media").map(e => e.storageKey)).size !== manifest.files.filter(e => e.kind === "media").length ||
      manifest.files.some((entry, i) => entry.file !== String(i).padStart(8, "0") + ".enc" || entry.ciphertextBytes !== entry.bytes + OVERHEAD)) refuse();
}
async function publishBytes(file: string, bytes: Buffer, mode: 0o400 | 0o600) {
  const directory = await protectedDirectory(dirname(path(file))), temp = join(directory, ".file-pending-" + randomBytes(16).toString("hex"));
  let published = false;
  try {
    const h = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await h.writeFile(bytes); await h.chmod(mode); await h.sync(); } finally { await h.close(); }
    await link(temp, file); published = true; await unlink(temp);
    const parent = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await parent.sync(); } finally { await parent.close(); }
  } catch (error) { if (published) await unlink(file).catch(() => {}); throw error; }
  finally { await unlink(temp).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
}
export async function captureInstallationFiles(options: SourceOptions & BundleOptions) {
  key(options.filesKey); hash.parse(options.databaseReceiptMac);
  path(options.bundleDirectory); requireSeparateRoots([options.mediaRoot, options.privateRoot, options.bundleDirectory]);
  await prospectiveDirectory(options.bundleDirectory);
  // Validate protected roots before reserving output. Any later source failure
  // leaves an incomplete bundle with no completion manifest.
  await protectedDirectory(options.mediaRoot); await protectedDirectory(options.privateRoot);
  const salt = randomBytes(32).toString("hex"), files: Entry[] = [];
  await createProtectedDirectory(options.bundleDirectory);
  const state = await sourceInventory(options, async (entry, bytes) => {
    const file = String(files.length).padStart(8, "0") + ".enc";
    const encrypted = sealFile(bytes, entry, options.filesKey, salt, options.databaseReceiptMac);
    try {
      const output = join(options.bundleDirectory, file), ciphertextSha256 = digest(encrypted);
      await publishBytes(output, encrypted, 0o400);
      const written = await readProtectedBytes(output, MAX_INSTALLATION_CONFIG_BYTES + OVERHEAD);
      try { if (written.length !== encrypted.length || digest(written) !== ciphertextSha256) refuse(); }
      finally { written.fill(0); }
      files.push({...entry, file, ciphertextBytes: encrypted.length, ciphertextSha256} as Entry);
    } finally { encrypted.fill(0); }
  });
  const payload = {format: FORMAT, salt, databaseReceiptMac: options.databaseReceiptMac, files, totalBytes: state.totalBytes};
  const manifest = installationFilesManifestSchema.parse({...payload, mac: signedPayload(payload, options.filesKey)});
  validateInventory(manifest); cancelled(options.signal);
  await publishProtectedJson(join(options.bundleDirectory, "manifest.json"), manifest);
  return {manifest, manifestSha256: digest(JSON.stringify(manifest) + "\n")};
}
async function authenticateBundle(options: BundleOptions) {
  key(options.filesKey); hash.parse(options.databaseReceiptMac); path(options.bundleDirectory);
  await protectedDirectory(options.bundleDirectory); cancelled(options.signal);
  const raw = await readProtectedBytes(join(options.bundleDirectory, "manifest.json"), MAX_MANIFEST_BYTES);
  let manifest: InstallationFilesManifest, manifestSha256: string;
  try {
    manifest = installationFilesManifestSchema.parse(JSON.parse(raw.toString("utf8")));
    validateInventory(manifest);
    const {mac, ...payload} = manifest;
    if (manifest.databaseReceiptMac !== options.databaseReceiptMac ||
        !timingSafeEqual(Buffer.from(mac, "hex"), Buffer.from(signedPayload(payload, options.filesKey), "hex")) ||
        !raw.equals(Buffer.from(JSON.stringify(manifest) + "\n"))) refuse();
    manifestSha256 = digest(raw);
  } finally { raw.fill(0); }
  const expected = ["manifest.json", ...manifest.files.map(entry => entry.file)].sort();
  if (JSON.stringify((await readdir(options.bundleDirectory)).sort()) !== JSON.stringify(expected)) refuse();
  for (const entry of manifest.files) {
    cancelled(options.signal);
    const encrypted = await readProtectedBytes(join(options.bundleDirectory, entry.file), MAX_INSTALLATION_CONFIG_BYTES + OVERHEAD);
    try { const bytes = openFile(encrypted, entry, options.filesKey, manifest.salt, manifest.databaseReceiptMac); bytes.fill(0); }
    finally { encrypted.fill(0); }
  }
  cancelled(options.signal);
  return {manifest, manifestSha256};
}
/** Authenticate all inventory/file bytes with no destination writes. The
 * caller owns and retains filesKey until restore completes; it may zero it in
 * its finally block. Returned metadata never contains plaintext file bytes. */
export async function prepareInstallationFiles(options: BundleOptions) {
  const prepared = await authenticateBundle(options), pinnedHash = prepared.manifestSha256;
  return {...prepared, async restore(target: {client: Client; mediaRoot: string; privateRoot: string}) {
    cancelled(options.signal);
    path(target.mediaRoot); path(target.privateRoot);
    requireSeparateRoots([options.bundleDirectory, target.mediaRoot, target.privateRoot]);
    await prospectiveDirectory(target.mediaRoot); await prospectiveDirectory(target.privateRoot);
    // Every file and the original inventory are authenticated again before any
    // target write, then each file is authenticated again at its actual use.
    const current = await authenticateBundle(options);
    if (current.manifestSha256 !== pinnedHash) refuse();
    const rows = await readyMedia(target.client);
    const expected = current.manifest.files.filter(e => e.kind === "media").map(e => ({id: e.id,
      storage_key: e.storageKey, content_type: e.contentType})).sort((a, b) => a.id.localeCompare(b.id, "en"));
    if (JSON.stringify(rows) !== JSON.stringify(expected)) refuse();
    cancelled(options.signal);
    await createProtectedDirectory(target.mediaRoot); await createProtectedDirectory(target.privateRoot);
    for (const entry of current.manifest.files) {
      cancelled(options.signal);
      const encrypted = await readProtectedBytes(join(options.bundleDirectory, entry.file), MAX_INSTALLATION_CONFIG_BYTES + OVERHEAD);
      try {
        const bytes = openFile(encrypted, entry, options.filesKey, current.manifest.salt, current.manifest.databaseReceiptMac);
        try {
          const output = entry.kind === "media" ? join(target.mediaRoot, entry.storageKey.slice("validated/".length)) : join(target.privateRoot, entry.name);
          await publishBytes(output, bytes, 0o600);
          const written = await readProtectedBytes(output, entry.kind === "media" ? MAX_INSTALLATION_MEDIA_BYTES : MAX_INSTALLATION_CONFIG_BYTES);
          try { if (written.length !== entry.bytes || digest(written) !== entry.sha256) refuse(); }
          finally { written.fill(0); }
        } finally { bytes.fill(0); }
      } finally { encrypted.fill(0); }
    }
    cancelled(options.signal);
    return {mediaFiles: expected.length, privateFiles: current.manifest.files.length - expected.length,
      bytes: current.manifest.totalBytes, activationAllowed: false as const};
  }};
}
