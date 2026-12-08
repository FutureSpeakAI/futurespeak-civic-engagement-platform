/** Explicit offline operator tool. Recovery never activates the installation. */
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
    process.stdout.write("Offline restricted-evidence capture, verification and closed restoration\n\n" +
      "  evidence-recovery-cli.mjs capture /absolute/protected/capture-plan.json\n" +
      "  evidence-recovery-cli.mjs capture-installation /absolute/protected/installation-capture-plan.json\n" +
      "  evidence-recovery-cli.mjs checkpoint-installation /absolute/protected/current-checkpoint-plan.json\n" +
      "  evidence-recovery-cli.mjs verify-database /absolute/protected/verification-plan.json\n" +
      "  evidence-recovery-cli.mjs restore /absolute/protected/restore-plan.json\n\n" +
      "Linux local storage only. Plans, credentials and keys must be protected local files.\n" +
      "Restore requires a new empty target and leaves the community closed. No activation\n" +
      "command exists. Database-only verification does not verify object bytes or independent\n" +
      "checkpoint custody. See docs/OFFLINE-EVIDENCE-CAPTURE.md.\n");
  } else {
    const result = await runEvidenceRecoveryCommand(args, {
      codeRoot: resolve(import.meta.dirname, "../../.."), signal: controller.signal,
      phase: value => { phase = value; },
    });
    process.stdout.write(JSON.stringify(result) + "\n");
  }
} catch {
  process.stderr.write("Offline evidence command failed during " + phase + ". No recovery or activation was approved. " +
    "Preserve partial output and any recovery hold; retry into new targets and namespaces. No private inputs were printed.\n");
  process.exitCode = 1;
} finally {
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
}
