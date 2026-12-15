// Construct only at the authenticated message boundary. A stored string is evidence,
// never a fresh grant. The runtime seal is intentionally lost in JSON.
declare const principal: unique symbol;
export type VerifiedPrincipal = string & { readonly [principal]: true };
const issued = new WeakSet<object>();
export function personRoot(userId?: string) {
  const ref = Object.freeze({ kind: "root", source: "person", subject: (userId ?? "local-owner") as VerifiedPrincipal } as const);
  issued.add(ref);
  return ref;
}
export const issuedHere = (ref: object) => issued.has(ref);
