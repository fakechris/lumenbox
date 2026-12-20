/** The public directory and the reviewed limits snapshot must agree on the endpoint, including region. */
export const sources = {
  anthropic: "anthropic", deepseek: "deepseek", openai: "openai", openrouter: "openrouter",
  "opencode-go": "opencode-go", minimax: "minimax-cn", "minimax-global": "minimax",
  kimi: "moonshotai-cn", "kimi-global": "moonshotai", glm: "zhipuai", "glm-global": "zai",
  siliconflow: "siliconflow-cn", "siliconflow-global": "siliconflow",
};

type Listing = { id?: unknown; status?: unknown; tool_call?: unknown; release_date?: unknown; modalities?: { output?: unknown } };
type Directory = Record<string, { id?: unknown; models?: Record<string, Listing> }>;

export function validModelId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,159}$/.test(id) && !id.includes("..");
}

/** Suggestions only. Never import prices, limits, addresses or permissions into the running host. */
export function modelNames(directory: Directory) {
  const picks: Record<string, string[]> = {};
  for (const [preset, source] of Object.entries(sources)) {
    const row = directory?.[source];
    if (row?.id !== source || !row.models) continue;
    const names = Object.entries(row.models).filter(([id, item]) => {
      if (item?.id !== id || item.tool_call !== true || item.status === "deprecated") return false;
      if (!validModelId(id)) return false;
      if (preset === "opencode-go" && id.endsWith("-free")) return false;
      return Array.isArray(item.modalities?.output) && item.modalities.output.includes("text");
    }).map(([id, item]) => ({ id, date: typeof item.release_date === "string" ? item.release_date : "" }))
      .sort((a, b) => Number(a.id.endsWith("-healthcare")) - Number(b.id.endsWith("-healthcare")) || b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
      .slice(0, 500).map(item => item.id);
    if (names.length) picks[preset] = names;
  }
  return picks;
}
