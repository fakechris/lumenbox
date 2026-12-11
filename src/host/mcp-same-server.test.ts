/** A running MCP server is kept across a reload only when nothing about it but its tool list changed (INV-2852). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { sameServer, type McpServerConfig } from "./mcp.ts";

const base: McpServerConfig = { name: "files", command: "node", args: ["server.js"], env: { ROOT: "/srv" }, sandbox: "off" } as McpServerConfig;

test("a change to confinement, write access, placement or secrets is another server; a change to the tools it may offer is not", () => {
  assert.equal(sameServer(base, { ...base }), true);
  assert.equal(sameServer(base, { ...base, allowedTools: ["read"] } as McpServerConfig), true, "the tool list is applied to the running server");
  assert.equal(sameServer({ ...base, env: { ROOT: "/srv" }, command: "node" }, base), true, "the order the fields were written in does not matter");
  for (const [what, changed] of Object.entries({
    sandbox: { sandbox: "on" }, allowWrite: { allowWrite: ["/srv/out"] }, host: { host: true }, hostOnlyTools: { hostOnlyTools: ["deploy"] },
    pollutesMemory: { pollutesMemory: true }, literalEnv: { literalEnv: { TOKEN: "x" } }, env: { env: { ROOT: "/other" } }, args: { args: ["other.js"] },
  })) {
    assert.equal(sameServer(base, { ...base, ...changed } as McpServerConfig), false, `${what} changed: the server is started again`);
  }
});
