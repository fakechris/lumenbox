/** A link as stored: the identity plus the incarnation it was bound under. */
export interface IdentityLink {
  identity: string;
  incarnation: number;
  browserExpiresAt?: number;
}

export function asLink(entry: string | IdentityLink | unknown): IdentityLink | undefined {
  if (typeof entry === "string") {
    const identity = entry.trim();
    // Plain strings predate incarnations; they were all bound under the
    // grandfathered incarnation, which is 1 by definition.
    return identity === "" ? undefined : { identity, incarnation: 1 };
  }
  if (typeof entry === "object" && entry !== null) {
    const link = entry as Partial<IdentityLink>;
    if (typeof link.identity === "string" && link.identity.trim() !== "") {
      return {
        identity: link.identity.trim(),
        incarnation: typeof link.incarnation === "number" ? link.incarnation : 1,
        browserExpiresAt: Number.isFinite(link.browserExpiresAt) ? link.browserExpiresAt : undefined,
      };
    }
  }
  return undefined;
}

export const ADMIN_SCOPES = ["quotas", "audit", "storage", "sessions", "directory", "selection"] as const;
export type AdminScope = typeof ADMIN_SCOPES[number];

export function parseAdminScopes(value: unknown): AdminScope[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const scopes = ADMIN_SCOPES.filter(key => value.includes(key));
  return scopes.length === value.length ? scopes : undefined;
}
