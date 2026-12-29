import type Anthropic from "@anthropic-ai/sdk";

// A budgeted episode owns this client. Summaries and exploration forks share its meter.
const singleRoute = new WeakSet<Anthropic>();
export function pinModelRoute(client: Anthropic): void {
  singleRoute.add(client);
}

export function pinnedModelRoute(client: Anthropic): boolean {
  return singleRoute.has(client);
}
