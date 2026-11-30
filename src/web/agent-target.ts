/**
 * Which sandbox a new agent is made in (INV-2420): one rule for the page's new-agent panel and for
 * every route that makes an agent — `POST /api/agents`, `/api/templates/stamp`, `/api/templates/import`
 * and `/api/catalog/install`.
 *
 * - **Nobody named one:** the person's own sandbox ("your sandbox"), else the installation's own box,
 *   else the first sandbox that can run an agent now. Never the sandbox of whichever agent happens to
 *   be selected: a person who had an agent of an attached, stopped sandbox open got their new agent
 *   made there, with no environment to run in.
 * - **A sandbox that cannot run an agent now** (not connected) is refused, in words, when it is
 *   named. The person's own sandbox and the installation's own box are the exception: they are
 *   started from where they are (the sidebar's "Start it", `agentbox box up`), and an agent made in
 *   one waits for it. The page holds itself to more — it offers that start rather than making an
 *   agent in a sandbox that is down.
 *
 * Plain functions shipped to the page as their own source (as first-screen.ts), so the page and the
 * routes (agent-target-route.ts) decide by the same code. This file imports nothing: the page imports it.
 */

/** A sandbox as the rule needs it: whether it answers now, and whether it is the person's own. */
export interface TargetBox { id: string; connected?: boolean; yours?: boolean }

/** Why a new agent cannot be made in this sandbox now, or "" when it can. */
function targetRefusalOf(box: TargetBox, own: string): "" | "stopped" {
  return box.connected || box.yours || box.id === own ? "" : "stopped";
}

/** Where a new agent goes when nobody said: the person's own sandbox, else the installation's, else the first that can take one. "" when none can. */
function defaultTargetOf(list: readonly TargetBox[], own: string): string {
  const chosen = list.find(box => box.yours) ?? list.find(box => box.id === own) ?? list.find(box => targetRefusalOf(box, own) === "");
  return chosen === undefined ? "" : chosen.id;
}

export const agentTarget = { targetRefusalOf, defaultTargetOf };

/** The same rule, as page source. */
export const AGENT_TARGET_LOGIC_JS = [targetRefusalOf, defaultTargetOf].map(fn => fn.toString()).join("\n");
