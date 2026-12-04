# Candidate distribution verification

The exact-source packaging utility validates the saved public manifest, produces
two deterministic archives from the same allowlisted paths, compares the bytes,
extracts one newly generated archive and verifies every extracted file, digest
and mode. The archive destination must be new and outside the checkout.

    node scripts/source-manifest.mjs . --check
    node scripts/create-verified-source.mjs . /path/outside/checkout/futurespeak-source.tar.gz

Distribution CI checks high-confidence credential patterns in original source,
compares actual installed Linux package identities with the retained license
inventory and verifies the retained notice hashes. A CycloneDX 1.6 component
inventory is generated for the installed package set; it is not a full graph,
an OS/image SBOM, or a legal compatibility opinion. Registry advisory scanning
must return an intelligible report and zero reported advisories to pass this
gate. A failed/unavailable query is not evidence of zero vulnerabilities.
Review platform-specific binaries, license obligations, source provenance and
vulnerability scope independently before release.
