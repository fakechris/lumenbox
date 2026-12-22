/**
 * What a sign-in made ends when a roster save takes the sign-in from the person who held it (INV-3398): its devices
 * and the side-door tokens minted from it. A sign-in may be somebody else's after the save, and a token judged by its
 * sign-in would then act as them. One place for every path that removes, revokes or moves a sign-in, because each of
 * them saves the roster (Principals.signInsTaken), and it runs before the new roster is written. A token minted for a
 * roster id is not touched.
 */

import type { Principals } from "../host/principals.ts";
import type { McpTokenStore } from "./mcp-tokens.ts";

export function endWhatSignInsMade(principals: Pick<Principals, "signInsTaken">, ends: { tokens: Pick<McpTokenStore, "revokeFor">; devices: (ids: readonly string[], by: string) => void }): void {
  // Tokens first: they are what a moved sign-in would act through, and their ledger is on disk before the roster is.
  principals.signInsTaken = (ids, by) => { ends.tokens.revokeFor(ids, true, by); ends.devices(ids, by); };
}
