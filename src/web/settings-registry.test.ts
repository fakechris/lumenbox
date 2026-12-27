/**
 * The Settings panes as listed are the panes as served (INV-1660): the dialog's tab row is the
 * registry's, and what a pane says it edits exists — a config.json key in AgentboxConfig, an API
 * route a server module answers — so the generated reference cannot name a field that is gone.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS_PANES } from "./settings-registry.ts";
import { tr } from "../i18n/messages.ts";

const SRC = join(import.meta.dirname, "..");

test("the registry's page panes have English and Chinese labels", () => {
  for (const pane of SETTINGS_PANES) {
    assert.equal(tr(`ui.pane.${pane.key}`, "en"), pane.title, "the English tab reads the registry's title");
    assert.equal(tr(`ui.pane.${pane.key}`, "zh"), pane.titleZh, "and the Chinese one its titleZh");
  }
});

test("every config key a pane names is in AgentboxConfig, and every API it names is served", () => {
  const config = readFileSync(join(SRC, "config.ts"), "utf8");
  const shape = /export interface AgentboxConfig \{([\s\S]*?)\n\}/.exec(config)![1]!;
  const keys = new Set([...shape.matchAll(/^ {2}(\w+)\??:/gm)].map(m => m[1]));
  const servers = readdirSync(join(SRC, "web"))
    .filter(name => name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith("-ui.ts") && name !== "settings-registry.ts")
    .map(name => readFileSync(join(SRC, "web", name), "utf8"))
    .join("\n");
  for (const pane of SETTINGS_PANES) {
    for (const key of pane.config) assert.ok(keys.has(key), `${pane.key}: config.json has no ${key}`);
    for (const api of pane.apis) assert.ok(servers.includes(`${api}"`) || servers.includes(`${api}/`) || servers.includes(`${api}'`), `${pane.key}: nothing serves ${api}`);
  }
});
