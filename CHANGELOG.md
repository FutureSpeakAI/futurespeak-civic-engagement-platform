# Changelog

## Unreleased — independent evidence storage milestone

- Separate local and S3-compatible ciphertext adapters with atomic create-only
  writes, bounded I/O, sanitized failures and private namespace checks.
- AES-256-GCM envelope encryption, external keyring, context binding, integrity
  verification, immutable sealing and persistent deletion tombstones.
- Authenticated application uploads under the unchanged ordinary-intake lock;
  evidence reads wait for successful audit commit before releasing plaintext.
- Ciphertext-only evidence export in backup format v2; conservative evidence
  quarantine on restore until current deletion-state reconciliation exists.
- Isolated adversarial storage/recovery and mocked HTTP route tests, plus safe
  CI and a read-only checker fix for restricted network-interface environments.
- This is not v1.0 or permission to collect real evidence. See the current
  [release status](docs/RELEASE-STATUS.md) and [test evidence](docs/TEST-EVIDENCE.md).

## v0.1.0 — safer public-source verification and packaging

- Removed the previous provisioning, privileged browser and destructive
  migration fault-injection helpers from public source.
- Added a genuinely read-only loopback smoke checker and deterministic
  source-manifest generation/checking.
- Regenerate the exported manifest after dependency and identity processing.
- Historical destructive integration results are not fresh release evidence.
- No production application feature or license was changed by this replacement.

### Initial standalone source release candidate

- Reusable publication, discussion, civic preparation, editorial and administration
  application derived from a previously tested neutral source baseline.
- New public title, expressly approved project credits and AGPL/dependency notices.
- Fictional generic fixtures and configurable eligibility labels/years rather
  than a private installation's local rules.
- Architecture and Mermaid diagrams, installation/operations/recovery guides,
  privacy/storage support matrix, contributor and release instructions.
- No installed accounts, private civic dataset, grant, artwork, evidence or Git history.

This entry is not a test result or an assertion that a release has been published.
Read exact release verification evidence for executed checks and failures.
There is no earlier public release of this standalone repository. Ordinary evidence
intake remains locked; no independent local/S3 evidence adapter is claimed.
