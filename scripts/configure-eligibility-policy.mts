/**
 * Trusted offline operator configuration, not admission or an intake unlock.
 * Never accepts evidence or changes an account, role, decision or launch state.
 */
import {readFile} from "node:fs/promises";
import {eligibilityPolicyConfiguration} from "../artifacts/api-server/src/platform/eligibility-policy-rules";
import {pool,query,transaction} from "../artifacts/api-server/src/platform/database";
import {verifyDatabaseTarget} from "../artifacts/api-server/src/platform/runtime-readiness";

try {
  if(!process.argv[2])throw Error("Supply a private JSON configuration file containing rules and a reason.");
  await verifyDatabaseTarget();
  const input=eligibilityPolicyConfiguration.parse(JSON.parse(await readFile(process.argv[2],"utf8")));
  const rules=input.rules;
  await transaction(async client=>{
    await query("LOCK TABLE eligibility_policies IN EXCLUSIVE MODE",[],client);
    const [row]=await query("SELECT coalesce(max(version),0)::int+1 AS next FROM eligibility_policies",[],client);
    await query("INSERT INTO eligibility_policies(version,rules,reason) VALUES($1,$2,$3)",
      [row.next,JSON.stringify(rules),input.reason.trim()],client);
  });
  process.stdout.write("Configured a new policy version. Prior eligibility must be reviewed again; intake and launch locks are unchanged.\n");
} catch {
  process.stderr.write("Policy configuration failed. Check the intended target, JSON schema and operator reason privately; no credential values are printed.\n");
  process.exitCode=1;
} finally { await pool.end(); }
