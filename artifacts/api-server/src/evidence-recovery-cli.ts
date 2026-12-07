/** Explicit offline operator tool. No restore or activation command exists. */
import {resolve} from "node:path";
import {runEvidenceRecoveryCommand} from "./platform/evidence-recovery-command";

process.umask(0o077);
const controller = new AbortController();
const stop = () => controller.abort(Error("Offline recovery interrupted"));
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
let phase = "inputs";
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    process.stdout.write("Offline restricted-evidence capture and database verification\n\n" +
      "  evidence-recovery-cli.mjs capture /absolute/protected/capture-plan.json\n" +
      "  evidence-recovery-cli.mjs verify-database /absolute/protected/verification-plan.json\n\n" +
      "Linux local storage only. Plans, credentials and keys must be protected local files.\n" +
      "No restore or activation command is available. Verification does not verify object bytes\n" +
      "or independent checkpoint custody. See docs/OFFLINE-EVIDENCE-CAPTURE.md.\n");
  } else {
    const result = await runEvidenceRecoveryCommand(args, {
      codeRoot: resolve(import.meta.dirname, "../../.."), signal: controller.signal,
      phase: value => { phase = value; },
    });
    process.stdout.write(JSON.stringify(result) + "\n");
  }
} catch {
  process.stderr.write("Offline evidence command failed during " + phase + ". No recovery or activation was approved. " +
    "Preserve partial capture output privately; retry into new output paths and a new backup namespace. No private inputs were printed.\n");
  process.exitCode = 1;
} finally {
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
}
