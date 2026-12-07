import {realpath, stat} from "node:fs/promises";
import {assert, query} from "./database";
import {externalDeliveryEnabled, externalPaymentsEnabled} from "./external-effects";

export const intakeUnavailable = "Evidence uploads and applications requiring source records are unavailable. Do not enter or upload personal records. Only an explicitly configured, currently effective policy requiring no participation or residency evidence permits ordinary membership applications. Existing withdrawal and deletion remain available.";

/**
 * There is deliberately no ordinary-runtime intake enable switch.
 * Only the automated harness's disposable Unix-socket database may exercise
 * fictional evidence workflows. No actor, request, email or role participates.
 */
export async function isolatedEligibilityFixture() {
  if (process.env.NODE_ENV !== "test" ||
      process.env.ELIGIBILITY_SYNTHETIC_FIXTURE !== "disposable-unix" ||
      externalDeliveryEnabled() || externalPaymentsEnabled()) return false;
  try {
    const target = new URL(process.env.DATABASE_URL || "");
    const socket = target.searchParams.get("host") || "";
    if (target.hostname !== "localhost" || target.pathname !== "/eligibility" ||
        !/^\/tmp\/fs-elig-[A-Za-z0-9_-]+\/socket$/.test(socket)) return false;
    const directory = socket.slice(0, -"/socket".length);
    const info = await stat(directory);
    if (await realpath(directory) !== directory || info.uid !== process.getuid?.() ||
        (info.mode & 0o077) !== 0) return false;
    const [actual] = await query(`SELECT inet_server_addr() IS NULL AS local_socket,
      current_database()='eligibility' AS disposable,
      md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint`);
    return !!actual.local_socket && !!actual.disposable &&
      !!process.env.EXPECTED_DATABASE_FINGERPRINT &&
      actual.fingerprint === process.env.EXPECTED_DATABASE_FINGERPRINT;
  } catch {
    return false;
  }
}

export async function assertEligibilityIntake() {
  assert(await isolatedEligibilityFixture(), 503, intakeUnavailable);
}
