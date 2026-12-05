/**
 * Single-view authorization for MCP tools (INV-2720).
 *
 * Discovery (`FindMcpTool`) and execution (`UseMcpTool`) must read the exact same
 * allowed-tool view — and when MCP servers finish connecting mid-turn, that view
 * must reflect newly discovered tools rather than an empty turn-start snapshot.
 */

export type AllowedMcpTools = readonly string[] | (() => readonly string[]);

export function resolveAllowedMcpTools(allowed: AllowedMcpTools | undefined): readonly string[] | undefined {
  if (allowed === undefined) return undefined;
  return typeof allowed === "function" ? allowed() : allowed;
}
