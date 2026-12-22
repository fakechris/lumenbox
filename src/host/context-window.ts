/** A model id alone does not identify the service accepting a request.
 * String keys are for standalone projections with no provider. Never publish
 * a provider observation under a bare model name. */
export type WindowRoute = string | {
  model: string; label?: string; baseUrl?: string; wire?: string; customModelSlot?: string; contextWindow?: number; windowSource?: "snapshot" | "configured"; compactAtTokens?: number;
};
const observed = new Map<string, number>();
function key(p: WindowRoute) {
  return typeof p === "string" ? p : JSON.stringify([p.label, p.baseUrl, p.wire, p.customModelSlot, p.model]);
}
export function noteContextWindow(p: WindowRoute, tokens: number | undefined) {
  if (tokens && Number.isSafeInteger(tokens) && tokens > 0) observed.set(key(p), tokens);
}
export function knownContextWindow(p: WindowRoute) {
  if (typeof p === "string") return observed.get(p);
  return observed.get(key(p)) ?? p.contextWindow;
}
/** Who said how large the window is: the endpoint's own usage, the person's setting, or the catalog. Undefined when nobody did. */
export function contextWindowSource(p: WindowRoute): "reported" | "configured" | "snapshot" | "profile" | undefined {
  if (observed.has(key(p))) return "reported";
  return typeof p === "string" || p.contextWindow === undefined ? undefined : p.windowSource ?? "profile";
}
