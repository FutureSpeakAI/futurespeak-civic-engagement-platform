import { after, test } from "node:test";
import assert from "node:assert/strict";

// Load the real serializer without starting a development pretty-print worker.
// Test files run in separate processes; restore the controlled setting afterward.
const priorEnvironment = process.env.NODE_ENV;
process.env.NODE_ENV = "production";
const { safeRequestPath } = await import("../src/lib/logger");
after(() => {
  if (priorEnvironment === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = priorEnvironment;
});

test("evidence identifiers are redacted for every route casing Express accepts", () => {
  for (const prefix of ["/api/eligibility/evidence/", "/api/Eligibility/Evidence/", "/API/ELIGIBILITY/EVIDENCE/"]) {
    assert.equal(safeRequestPath(`${prefix}synthetic-sensitive-id/upload?token=synthetic-secret`), `${prefix}[redacted]/upload`);
    assert.equal(safeRequestPath(`${prefix}synthetic%2Fencoded-identifier`), `${prefix}[redacted]`);
  }
});

test("password-reset and media-upload capabilities are redacted regardless of route casing", () => {
  for (const prefix of ["/api/auth/reset-password/", "/api/auth/RESET-PASSWORD/", "/api/media-upload/", "/api/Media-Upload/"]) {
    assert.equal(safeRequestPath(`${prefix}synthetic-capability?token=synthetic-query-secret`), `${prefix}[redacted]`);
  }
});

test("nonsensitive paths remain readable while query strings and missing URLs stay safe", () => {
  assert.equal(safeRequestPath("/api/healthz?synthetic-secret=hidden"), "/api/healthz");
  assert.equal(safeRequestPath("/news/synthetic-story"), "/news/synthetic-story");
  assert.equal(safeRequestPath(undefined), undefined);
});
