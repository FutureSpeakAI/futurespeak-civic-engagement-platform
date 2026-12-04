import { readFile } from "node:fs/promises";
import { query, pool, assert, transaction } from "./database";
import { verifyPreviewTarget } from "./development-preview";

// Explicit DEVELOPMENT command. Never called by startup, builds, workers or Publish.
try {
  await verifyPreviewTarget();
  const operation = process.argv[2];
  assert(["reserve", "revoke"].includes(operation), 400, "Use reserve or revoke.");
  await query(await readFile(new URL("../../migrations/022-development-preview.sql", import.meta.url), "utf8"));
  const result = await transaction(async client => {
    if (operation === "reserve") {
      await query(`INSERT INTO development_preview_grants(id,subject,expires_at)
        VALUES('development-preview','Preview participant',now()+interval '7 days') ON CONFLICT DO NOTHING`, [], client);
    } else {
      await query("UPDATE development_preview_grants SET revoked_at=coalesce(revoked_at,now()) WHERE id='development-preview'", [], client);
      await query('DELETE FROM "session" WHERE "userId"=(SELECT user_id FROM development_preview_grants WHERE id=$1)', ["development-preview"], client);
    }
    const [grant] = await query(`SELECT id,subject,created_at,expires_at,revoked_at,
      CASE WHEN user_id IS NULL THEN 'awaiting_secure_enrollment' ELSE 'enrolled' END AS status
      FROM development_preview_grants WHERE id='development-preview'`, [], client);
    return grant;
  });
  process.stdout.write(JSON.stringify(result) + "\n");
} finally { await pool.end(); }
