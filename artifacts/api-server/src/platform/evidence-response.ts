import type {ServerResponse} from "node:http";

/** Retain live response bytes until the write finishes or its connection closes.
 * A close during earlier awaited work will not be emitted again, so check the
 * terminal state after registering cleanup and refuse to send on a dead reply. */
export function prepareEvidenceResponse(response: ServerResponse, bytes: Buffer): boolean {
  const wipe = () => {
    bytes.fill(0);
    response.off("finish", wipe);
    response.off("close", wipe);
  };
  response.once("finish", wipe);
  response.once("close", wipe);
  if (response.destroyed || response.writableFinished) {
    wipe();
    return false;
  }
  return true;
}
