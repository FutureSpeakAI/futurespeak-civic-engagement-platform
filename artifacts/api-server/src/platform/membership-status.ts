/** A timed restriction expires without requiring a member to sign in first. */
export function activeMembershipSql(alias = "") {
  const prefix = alias ? `${alias}.` : "";
  return `(${prefix}status='active' OR (${prefix}status='timeout' AND ${prefix}restricted_until IS NOT NULL AND ${prefix}restricted_until<=now()))`;
}
