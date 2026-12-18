/** Minimal durable lineage for tests constructing a child ledger directly. */
export function parentScope(agent: string, conversation: string) {
  return { lineage: { id: "parent-execution", participants: [{ agent, conversation, box: "test-box" }] } };
}
