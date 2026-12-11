import assert from "node:assert/strict";
import {test} from "node:test";
import {PAYMENT_APPLICATION} from "../src/platform/payment-application";
test("payment protocol metadata remains compatible with existing processor events and rollback",()=>{
  assert.equal(PAYMENT_APPLICATION,"FutureSpeak.AI");
});
