/** One bounded, tool-free call of the cheaper model, made beside the turns (orchestrator.ts `askBounded`). */
export interface BoundedAsk {
  system: string;
  prompt: string;
  maxTokens: number;
  timeoutMs: number;
  kind: "steward" | "handoff" | "recap";
  signal?: AbortSignal;
  /** The person it is made for: their caps count it. */
  principal?: string;
  /** The conversation it is about, where the call is of one. */
  conversation?: string;
}

/** What came back; undefined when the call could not be made. */
export type BoundedAnswer = { text: string; truncated: boolean } | undefined;
