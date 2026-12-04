import {assert} from "./database";
import {developmentPreviewEnabled} from "./development-preview-policy";

/** Staging overrides every opt-in, including delayed work from an old queue. */
export const privateStaging=()=>process.env.PRIVATE_STAGING==="true";
export const externalDeliveryEnabled=()=>!privateStaging()&&!developmentPreviewEnabled()&&process.env.ALLOW_EXTERNAL_DELIVERY==="true";
export const externalPaymentsEnabled=()=>!privateStaging()&&!developmentPreviewEnabled()&&process.env.ALLOW_PAYMENTS==="true";
export function assertExternalPaymentsAllowed(){
  assert(externalPaymentsEnabled(),503,"Payments and processor operations are disabled. No external transaction was attempted.");
}
