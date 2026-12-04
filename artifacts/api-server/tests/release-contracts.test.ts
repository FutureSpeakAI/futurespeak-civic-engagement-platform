import {test,after} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {createRequire} from "node:module";

// No running installation or external database is read by this unit suite.
process.env.NODE_ENV="test";
process.env.DATABASE_URL="postgresql://fixture@localhost:1/release_fixture";
process.env.BETTER_AUTH_SECRET=randomBytes(32).toString("hex");
process.env.ALLOW_EXTERNAL_DELIVERY="false";
process.env.ALLOW_PAYMENTS="false";
delete process.env.ELIGIBILITY_SYNTHETIC_FIXTURE;
const {eligibilityRules}=await import("../src/platform/eligibility-policy");
const {isolatedEligibilityFixture,assertEligibilityIntake}=await import("../src/platform/eligibility-intake");
const {externalDeliveryEnabled,externalPaymentsEnabled}=await import("../src/platform/external-effects");
const {pool}=await import("../src/platform/database");
after(()=>pool.end());
const base={years:[],participationRequired:false,residencyRequired:false,municipality:"Fictional borough",party:"Fictional association"};

test("optional policy accepts no evidence or election years without importing a local rule",()=>{
  assert.deepEqual(eligibilityRules.parse(base),base);
});
test("participation years are required only when participation is required",()=>{
  assert.equal(eligibilityRules.safeParse({...base,participationRequired:true}).success,false);
  assert.equal(eligibilityRules.safeParse({...base,participationRequired:true,years:[2099]}).success,true);
});
test("labels are configurable rather than a fixed organization identity",()=>{
  const configured={...base,party:"Fictional cooperative",municipality:"Example region"};
  assert.equal(eligibilityRules.parse(configured).party,configured.party);
  assert.equal(eligibilityRules.safeParse({...base,party:""}).success,false);
});
test("invalid years and unknown rule fields are rejected",()=>{
  assert.equal(eligibilityRules.safeParse({...base,years:[2400]}).success,false);
  assert.equal(eligibilityRules.safeParse({...base,openIntake:true}).success,false);
});
test("independent general-media configuration cannot open restricted intake",async()=>{
  process.env.MEDIA_DIR="/tmp/fictional-general-media";
  process.env.S3_BUCKET="fictional-not-connected";
  assert.equal(await isolatedEligibilityFixture(),false);
  await assert.rejects(assertEligibilityIntake());
});
test("external delivery and payments remain disabled in the isolated configuration",()=>{
  assert.equal(externalDeliveryEnabled(),false);
  assert.equal(externalPaymentsEnabled(),false);
});
test("native storage SDK's patched CommonJS UUID dependency retains its v4 interface",()=>{
  const sdk=createRequire(import.meta.resolve("@replit/object-storage"));
  const cloud=createRequire(sdk.resolve("@google-cloud/storage"));
  const http=createRequire(cloud.resolve("gaxios"));
  const uuid=http("uuid");
  assert.match(uuid.v4(),/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  // Import resolution only: no storage client, credential lookup or network.
});
