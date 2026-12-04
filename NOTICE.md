# Copyright and dependency notices

Original FutureSpeak.AI application contributions and this standalone platform
release are AGPL-3.0-only, except third-party code/assets retained under their own
terms. Contributors retain their copyright; no assignment is required.

Retain `LICENSES/`, including the dependency inventory, copied upstream notices and
applicable license texts. Some packages include declared-SPDX references rather
than a package-bundled original file. Those are complete, explicitly labelled
canonical license texts, not invented author notices. Inspect redistribution
obligations for the actual packages you distribute. Do not rewrite upstream notices.

The starter structure and reusable components include upstream open-source work.
The original starter metadata identified the workspace license as MIT, but did
not include an author notice; that historical metadata is not a substitute for
reviewing third-party notices. Do not remove upstream copyright/license notices.
Major dependencies include React, Vite, Express, Better Auth core, PostgreSQL,
Drizzle ORM, Zod, TanStack Query, Radix UI, Tailwind, Lucide, sanitize-html, Sharp/
libvips, node-postgres, Stripe SDK, Nodemailer and AWS SDK. Their licenses differ;
this summary is not a compatibility certification or substitute for exact notices.

Run `node scripts/generate-notices.mjs` after dependency changes. Keep pinned
lockfile provenance and review native binary licenses. No provider endorsement
is implied. Project credits and licensing explanation are in
`docs/LICENSE-AND-ATTRIBUTION.md`.
