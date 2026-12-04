/** Shared vocabulary for operator-authored release verification extensions. */
export type VerificationState = "passed" | "failed" | "not-run" | "unsupported";
export interface VerificationResult {
  name: string;
  state: VerificationState;
  scope: string;
}
