# Obtain and verify a public source distribution

Use the [release status](RELEASE-STATUS.md) first. This is a developer preview,
not an authorization to accept real restricted evidence or enable external effects.

## Choose an exact revision

Visit the public [repository](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform)
and its [Actions runs](https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform/actions).
Select a full commit SHA with successful required workflows, not an arbitrary
moving branch or a similarly named older run. Read the release checkpoint in
[TEST-EVIDENCE.md](TEST-EVIDENCE.md). A source checksum does not prove security.

### Option A: Git checkout (no GitHub login needed for public source)

```sh
git clone https://github.com/FutureSpeakAI/futurespeak-civic-engagement-platform.git
cd futurespeak-civic-engagement-platform
git checkout --detach 7f66d098c97402148e1ed2330c9f380419e4c8cc
node scripts/source-manifest.mjs . --check
node scripts/verify-public-delta.mjs .
```

The example pins the December 11 verified portable preview merge. Use another
revision only after checking its own evidence. GitHub's own source ZIP/tar.gz
downloads have a different archive format and should not be compared to the
deterministic project tarball checksum.

### Option B: Verified source archive from distribution CI

On a successful **Distribution verification** run that includes the artifact
upload step, download the artifact named `verified-public-source`. GitHub
Actions artifact downloads may require sign-in and expire after the stated
retention period. Extract the outer artifact ZIP into an empty directory.

The artifact contains only the generated source tarball, `SHA256SUMS` and
`SOURCE-COMMIT` (the workflow checkout identity, which can be a synthetic merge
commit on a PR run). Prefer the successful main-branch run for distribution.
On Linux, verify before extracting:

```sh
sha256sum -c SHA256SUMS
mkdir source
tar -xzf futurespeak-source.tar.gz -C source
cd source
node scripts/source-manifest.mjs . --check
node scripts/verify-public-delta.mjs .
```

Compare the digest and commit to the corresponding trusted workflow log. Do not
accept a source bundle from an unknown party based only on a checksum shipped
inside that same bundle. No database dump, environment file, credential,
private configuration or installation media belongs in this download.

### Option C: Reproduce the deterministic archive

With Node.js 24 and GNU tar on Linux, run the manifest and screening checks in a
clean verified checkout, then run:

```sh
node scripts/create-verified-source.mjs . ../futurespeak-source.tar.gz
sha256sum ../futurespeak-source.tar.gz
```

Choose an output path outside the checkout that does not already exist.
Compare the result to the exact revision's distribution workflow. Use
[Quickstart](QUICKSTART.md) to install; preserve the license and dependency
notices. See [Operations](OPERATIONS.md) for upgrades and data recovery.
