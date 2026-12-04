import app from "./app";
import { logger } from "./lib/logger";
import { startWorker } from "./platform/worker";
import {hydratePrivateInstallation} from "./platform/installation-storage";
import {verifyRuntimeDatabase} from "./platform/runtime-readiness";
import {importPinnedInstallationContent} from "./platform/installation-content";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

await verifyRuntimeDatabase();
await hydratePrivateInstallation();
await importPinnedInstallationContent();
app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  if(process.env.NODE_ENV==="development" || process.env.WORKER_IN_WEB==="true")startWorker();
});
