/** Fictional operator attestations in the proven disposable native CI database only. */
import assert from "node:assert/strict";

export async function verifyOwnerReadiness({db,dir,guest,ob,mb,noMfa,saved}){
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.equal(process.env.NODE_ENV,"production");
  assert.equal(process.env.ELIGIBILITY_SYNTHETIC_FIXTURE,undefined);
  assert.equal(process.env.ALLOW_EXTERNAL_DELIVERY,"false");
  assert.equal(process.env.ALLOW_PAYMENTS,"false");
  assert.equal(process.env.DATABASE_URL,`postgresql://fixture@localhost:55432/future_fixture?host=${dir}/socket`);
  assert.deepEqual((await db.query("SELECT current_database() AS name,inet_server_addr() IS NULL AS local")).rows[0],{name:"future_fixture",local:true});
  const revision=process.env.APP_REVISION;assert.match(revision,/^[a-f0-9]{40}$/);
  const admin=async()=>(await ob.action("prelaunch-admin")).data;
  const state=async()=>{const data=await admin();assert.equal(data.appRevision,revision);return data.launch;};
  const access=async(next,status=200,version)=>(await ob.action("prelaunch-access",{state:next,version:version??(await state()).version,confirmation:next==="open"?"OPEN COMMUNITY":"RECLOSE COMMUNITY"},undefined,status));
  const schedule=async(notBefore,status=200,version)=>(await ob.action("prelaunch-opening-date",{notBefore,version:version??(await state()).version,reason:"Fictional isolated fixture schedule; not a production opening."},undefined,status));
  const keys=["candidate-security","prelaunch-acceptance","directory-freshness","human-accessibility","operator-facts","private-deployment"];
  const observed=()=>new Date(Date.now()-1000).toISOString();
  const payload=(version=0,patch={})=>({version,status:"verified",evidence:"Fictional observation for an isolated API-contract test. This fixture does not establish real human accessibility, operator facts, production security or deployment readiness.",reference:`synthetic-ci://ordinary-runtime/${revision}/operator-check`,evidenceAt:observed(),testedVersion:revision,nextAction:"",attestation:true,...patch});
  const record=(id,data,status=200)=>ob.action("prelaunch-readiness-save",data,id,status);
  const initial=await admin();
  assert.equal(initial.launch.state,"closed");assert.equal(initial.appRevision,revision);
  assert.deepEqual(initial.readiness.filter(row=>row.required).map(row=>row.id),keys);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM readiness_evidence")).rows[0].n,0,"migration must never seed approvals");

  await mb.action("prelaunch-readiness-save",payload(),keys[0],403);
  await noMfa.action("prelaunch-readiness-save",payload(),keys[0],401);
  const scheduleInput={version:initial.launch.version,notBefore:observed(),reason:"Fictional schedule must require the current owner and MFA."};
  await mb.action("prelaunch-opening-date",scheduleInput,undefined,403);
  await noMfa.action("prelaunch-opening-date",scheduleInput,undefined,401);
  await mb.action("prelaunch-access",{state:"open",version:initial.launch.version,confirmation:"OPEN COMMUNITY"},undefined,403);
  await noMfa.action("prelaunch-access",{state:"open",version:initial.launch.version,confirmation:"OPEN COMMUNITY"},undefined,401);

  // Remove only the existing fictional owner's already-issued proof, then
  // restore that exact proof. This tests an authenticated but unproved owner;
  // it neither generates MFA proof nor changes production authorization.
  const proofs=(await db.query('SELECT p.* FROM mfa_sessions p JOIN "session" s ON s.id=p.session_id WHERE s."userId"=$1',[saved.ownerId])).rows;
  assert.ok(proofs.length>0);
  const proofIds=proofs.map(row=>row.session_id);
  try{
    await db.query("DELETE FROM mfa_sessions WHERE session_id=ANY($1::text[])",[proofIds]);
    const owner=await ob.session();assert.equal(owner.authenticated,true);assert.equal(owner.mfaVerified,false);
    await record(keys[0],payload(),403);
    await ob.action("prelaunch-opening-date",scheduleInput,undefined,403);
    await ob.action("prelaunch-access",{state:"open",version:initial.launch.version,confirmation:"OPEN COMMUNITY"},undefined,403);
  }finally{
    for(const row of proofs)await db.query("INSERT INTO mfa_sessions(session_id,proof_order,verified_at,factor_hash,factor_cutoff) VALUES($1,$2,$3,$4,$5)",[row.session_id,row.proof_order,row.verified_at,row.factor_hash,row.factor_cutoff]);
  }
  assert.equal((await ob.session()).mfaVerified,true);

  await schedule("2030-02-31T00:00:00Z",400);
  await schedule("not-a-date",400);
  const earliest=new Date(Date.now()-86400000).toISOString();
  await schedule(earliest);
  assert.equal((await state()).version,initial.launch.version+1);
  assert.equal((await guest.request("/api/site")).prelaunch.closed,true,"schedule changes must not open");
  assert.equal((await guest.request("/api/site")).prelaunch.openingNotBefore,earliest);
  await schedule(earliest,409,initial.launch.version);
  await access("open",409);
  await record("not-a-required-check",payload(),400);
  for(const patch of [{attestation:false},{evidence:"Passed"},{reference:"ok"},
    {evidenceAt:new Date(Date.now()+86400000).toISOString()},
    {evidenceAt:new Date(Date.now()-8*86400000).toISOString()},
    {testedVersion:"fedcba9876543210fedcba9876543210fedcba98"}])
    await record(keys[0],payload(0,patch),400);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM readiness_evidence")).rows[0].n,0);

  let firstVersion=0;
  for(const status of ["not_tested","blocked","failing"]){
    const result=await record(keys[0],payload(firstVersion,{status,nextAction:"Perform the actual check before a real operator opening.",evidenceAt:new Date(Date.now()-8*86400000).toISOString()}));
    firstVersion=result.data.receipt.version;
    assert.equal(result.data.receipt.recordingKind,"operator_recorded");
    await access("open",409);
  }
  await record(keys[0],payload(0),409);
  const receipt=(await record(keys[0],payload(firstVersion))).data.receipt;
  assert.equal(receipt.version,firstVersion+1);
  for(const key of keys.slice(1,-1))await record(key,payload());
  await access("open",409);
  await record(keys.at(-1),payload());
  assert.equal((await admin()).readiness.filter(row=>row.required&&row.currentForOpening).length,6);
  assert.equal((await guest.request("/api/site")).prelaunch.closed,true,"six records must not open automatically");

  // Model stale/imported receipt corruption only in this disposable fixture.
  // Opening must independently reject each state even though the save API
  // cannot create it. Restore the exact fictional row after every attempt.
  const original=(await db.query("SELECT * FROM readiness_evidence WHERE id=$1",[keys[0]])).rows[0];
  for(const [column,value]of [["evidence_at",new Date(Date.now()-8*86400000)],
    ["evidence_at",new Date(Date.now()+86400000)],
    ["tested_version","fedcba9876543210fedcba9876543210fedcba98"],
    ["recording_kind","legacy_unattested"],["attestation",""]]){
    assert.ok(["evidence_at","tested_version","recording_kind","attestation"].includes(column));
    try{
      const changed=await db.query(`UPDATE readiness_evidence SET ${column}=$2 WHERE id=$1 AND recorded_by=$3`,[keys[0],value,saved.ownerId]);
      assert.equal(changed.rowCount,1);await access("open",409);
    }finally{await db.query(`UPDATE readiness_evidence SET ${column}=$2 WHERE id=$1 AND recorded_by=$3`,[keys[0],original[column],saved.ownerId]);}
  }
  await schedule(new Date(Date.now()+86400000).toISOString());
  await access("open",409);
  await schedule(earliest);
  await access("open",409,initial.launch.version);
  const beforeOpen=await state();
  let opened=false;
  async function reclose(){
    if(!opened)return;
    const before=await state();await access("closed");opened=false;
    const after=await state();assert.equal(after.state,"closed");assert.equal(after.version,before.version+1);
    assert.equal((await guest.request("/api/site")).prelaunch.closed,true);
    await mb.request("/api/records?kind=article",{status:403});
    const audit=(await db.query("SELECT action,detail FROM audit WHERE action IN('prelaunch-readiness-recorded','prelaunch-opening-date','prelaunch-access') ORDER BY created_at")).rows;
    assert.ok(audit.some(row=>row.action==="prelaunch-access"&&row.detail.to==="open"));
    assert.ok(audit.some(row=>row.action==="prelaunch-access"&&row.detail.to==="closed"));
    assert.ok(audit.some(row=>row.action==="prelaunch-opening-date"&&row.detail.to===earliest));
    assert.ok(audit.some(row=>row.action==="prelaunch-readiness-recorded"&&row.detail.previous?.status==="failing"&&row.detail.recorded.status==="verified"));
    console.log("PASS owner readiness: six explicitly synthetic operator attestations, immutable revision, freshness, ownership/MFA, optimistic edits, audited schedule, no auto-open, real owner open/reclose APIs; no production or human certification claimed");
  }
  try{
    await access("open");opened=true;
    const after=await state();assert.equal(after.state,"open");assert.equal(after.version,beforeOpen.version+1);
    assert.equal((await guest.request("/api/site")).prelaunch.closed,false);
    await record(keys[0],payload(receipt.version),409);
    await schedule(earliest,409);
    return reclose;
  }catch(error){await reclose();throw error;}
}
