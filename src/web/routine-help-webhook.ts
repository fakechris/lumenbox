import type { HelpKind } from "../host/routine-help.ts";

export interface HelpNotice {
  id: string;
  agent: string;
  kind: HelpKind;
  firstAt: string;
}

/** The operator supplies the URL. A routine can neither choose a destination nor supply free-form text. */
export function helpWebhook(raw: string | undefined, organisation: () => boolean, log: (line: string) => void, post = fetch) {
  if (!raw?.trim()) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error();
  } catch {
    log("Routine help webhook needs an HTTPS URL without credentials or a fragment");
    return undefined;
  }
  return async ({ id, agent, kind, firstAt }: HelpNotice, signal: AbortSignal): Promise<boolean> => {
    if (!organisation()) return false;
    const response = await post(url, {
      method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: { "Content-Type": "application/json", "Idempotency-Key": id },
      body: JSON.stringify({ event: "routine.needs_human", id, agent, kind, firstAt }),
    });
    await response.body?.cancel().catch(() => {});
    return response.ok;
  };
}
