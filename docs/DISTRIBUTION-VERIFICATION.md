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

The Compose workflow builds a unique image and runs a fresh hosted-runner
project on an internal network, with generated synthetic credentials and
external effects disabled. It checks non-root runtime, migrations, registration,
worker processing, restart and a populated database restore. It never tests an
existing installation or asserts production ingress/TLS/provider conformance.
The native runtime workflow also audits six closed-site public routes at 1280
and 320 CSS pixels using Chromium, axe and keyboard navigation. This does not
replace human screen-reader, zoom and private-administrator testing.
