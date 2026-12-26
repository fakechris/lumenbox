// Each live evaluation scripts the person at the same boundary as the offline scenarios.
// Issue the reference here so the caller and the execution always name the same person.
export async function evalPrompt(orchestrator, agentId, text, userId) {
  const { personRoot } = await import("../../src/agents/principal-root.ts");
  return orchestrator.prompt(agentId, text, { userId }, { execution: personRoot(userId) });
}
