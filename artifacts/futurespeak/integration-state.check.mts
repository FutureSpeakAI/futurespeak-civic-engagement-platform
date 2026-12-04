import assert from "node:assert/strict";
import { integration, integrationLabel } from "./src/lib/integration-state.ts";

const provider = (status: string) => [{ name: "Email", status, detail: "Isolated readiness check" }];
assert.equal(integration(provider("configured_unverified"), "mail").usable, true);
assert.equal(integration(provider("configured_unverified"), "mail").ok, false);
assert.equal(integration(provider("verified"), "mail").usable, true);
assert.equal(integration(provider("verified"), "MAIL").ok, true);
assert.equal(integration(provider("failing"), "mail").usable, false);
assert.equal(integration(provider("needs_setup"), "mail").usable, false);
assert.equal(integration([], "mail").usable, false);
assert.equal(integrationLabel("configured_unverified"), "configured, not tested");
console.log("Provider readiness: configured/unverified, verified, failing and absent states passed.");
