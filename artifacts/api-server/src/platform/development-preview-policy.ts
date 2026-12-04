export type PreviewGrant = {
  id: string; subject: string; user_id: string | null;
  created_at: Date | string; expires_at: Date | string; revoked_at: Date | string | null;
};
export function previewGrantActive(grant: PreviewGrant, now = Date.now()) {
  return !grant.revoked_at && new Date(grant.created_at).getTime() <= now &&
    new Date(grant.expires_at).getTime() > now;
}
export function previewNativeOperationAllowed(path: string, method: string, factorEnrolled: boolean) {
  if (method === "GET") return path === "/api/auth/get-session";
  if (method !== "POST") return false;
  return ["/api/auth/sign-out", "/api/auth/sign-in/email", "/api/auth/two-factor/verify-totp",
    "/api/auth/two-factor/verify-backup-code"].includes(path) ||
    path === "/api/auth/two-factor/enable" && !factorEnrolled;
}
export function developmentPreviewEnabled(env = process.env) {
  return env.NODE_ENV === "development" && env.DEVELOPMENT_PREVIEW === "true";
}
