/**
 * Tests for the config file.
 *
 * It is meant to be edited by hand, so the cases that matter are the malformed ones:
 * a config someone mistyped must not stop the UI from starting, and it must say what
 * it ignored rather than silently running on a different value.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { statSync } from "node:fs";
import {
  DEFAULT_CONFIG,
  applyConfigEnv,
  reapplyConfigEnv,
  resetConfigEnvForTests,
  configPath,
  ensureConfigFile,
  envNumber,
  loadConfig,
  saveConfig,
} from "./config.ts";
import { resolveProvider } from "./host/provider.ts";

import { tempDir, useTempDirCleanup } from "./testing/temp-dir.ts";

useTempDirCleanup();

/** Each test gets its own home, so none of them sees another's config. */
function withHome(contents?: string): { warnings: string[] } {
  const home = tempDir("agentbox-config-");
  process.env.AGENTBOX_HOME = home;
  delete process.env.AGENTBOX_CONFIG;
  if (contents !== undefined) writeFileSync(join(home, "config.json"), contents, "utf8");
  return { warnings: [] };
}

test("no config file means the defaults", () => {
  const { warnings } = withHome();
  assert.deepEqual(loadConfig(line => warnings.push(line)), DEFAULT_CONFIG);
  assert.deepEqual(warnings, []);
});

test("a value in the file wins over the default", () => {
  const { warnings } = withHome('{"activityLimit": 1200}');
  assert.equal(loadConfig(line => warnings.push(line)).activityLimit, 1200);
  assert.deepEqual(warnings, []);
});

test("unknown keys are ignored, so a newer config still loads", () => {
  const { warnings } = withHome('{"activityLimit": 10, "somethingLater": {"a": 1}}');
  assert.equal(loadConfig(line => warnings.push(line)).activityLimit, 10);
  assert.deepEqual(warnings, []);
});

test("connectorVersions pins a door to an exact version, and a range is refused with a word (INV-813)", () => {
  const { warnings } = withHome('{"connectorVersions": {"notion": "2.6.0", "slack": "^1.3.0", "figma": 7}}');
  const config = loadConfig(line => warnings.push(line));
  assert.deepEqual(config.connectorVersions, { notion: "2.6.0" });
  assert.equal(warnings.length, 2);
  assert.match(warnings[0]!, /connectorVersions\.slack must be an exact version/);
  assert.match(warnings[1]!, /connectorVersions\.figma must be an exact version/);
});

test("broken JSON falls back to the defaults and says so", () => {
  const { warnings } = withHome('{"activityLimit": 400,}');
  assert.deepEqual(loadConfig(line => warnings.push(line)), DEFAULT_CONFIG);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /not valid JSON/);
});

// INV-2848: a save used to start from the defaults and write over a file it could not parse, so a config.json cut
// short by a crash lost its provider keys for good at the first setting changed afterwards.
test("a save never writes over a config it could not read: the unreadable file is kept beside the new one, and said", t => {
  const damaged = '{"provider": "minimax", "env": {"MINIMAX_API_KEY": "sk-still-here"';
  withHome(damaged);
  const said: string[] = [];
  t.mock.method(console, "error", (line: unknown) => { said.push(String(line)); });
  saveConfig({ model: "m-new" });
  const home = process.env.AGENTBOX_HOME!;
  const kept = readdirSync(home).filter(name => name.startsWith("config.json.unreadable-"));
  assert.equal(kept.length, 1, readdirSync(home).join(", "));
  assert.equal(readFileSync(join(home, kept[0]!), "utf8"), damaged, "byte for byte what was there");
  assert.equal(loadConfig().model, "m-new", "the save itself went through, from the defaults");
  assert.equal(said.length, 1);
  assert.match(said[0]!, /^config: .*config\.json could not be read and was not overwritten: it is kept as .*config\.json\.unreadable-/);
  saveConfig({ model: "m-newer" });
  assert.equal(readdirSync(home).filter(name => name.startsWith("config.json.unreadable-")).length, 1, "a readable file is saved over as before");
  assert.deepEqual(readdirSync(home).filter(name => name.endsWith(".tmp")), [], "no half file is left beside it");
});

test("a value of the wrong type falls back and says so", () => {
  const { warnings } = withHome('{"activityLimit": "lots"}');
  assert.equal(
    loadConfig(line => warnings.push(line)).activityLimit,
    DEFAULT_CONFIG.activityLimit
  );
  assert.match(warnings[0]!, /whole number/);
});

test("a number written as a string is still read", () => {
  const { warnings } = withHome('{"activityLimit": "50"}');
  assert.equal(loadConfig(line => warnings.push(line)).activityLimit, 50);
  assert.deepEqual(warnings, []);
});

test("an out-of-range value is clamped, not obeyed", () => {
  const { warnings } = withHome('{"activityLimit": 0}');
  assert.equal(loadConfig(line => warnings.push(line)).activityLimit, 1);
  assert.match(warnings[0]!, /between 1 and/);

  const huge = withHome('{"activityLimit": 999999999}');
  const limit = loadConfig(line => huge.warnings.push(line)).activityLimit;
  assert.ok(limit < 999999999, String(limit));
  assert.match(huge.warnings[0]!, /between 1 and/);
});

test("a config that is not an object falls back", () => {
  const { warnings } = withHome("[1, 2, 3]");
  assert.deepEqual(loadConfig(line => warnings.push(line)), DEFAULT_CONFIG);
  assert.match(warnings[0]!, /should contain an object/);
});

test("the file is written on first use, so the settings are findable", () => {
  withHome();
  const path = ensureConfigFile();
  assert.equal(path, configPath());
  assert.ok(existsSync(path));
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), DEFAULT_CONFIG);

  // Writing again must not overwrite what someone edited.
  writeFileSync(path, '{"activityLimit": 7}\n', "utf8");
  ensureConfigFile();
  assert.equal(loadConfig().activityLimit, 7);
});


// ── the persisted provider choice ────────────────────────────────────────────────────

test("provider, model, baseUrl and env load, and wrong types are ignored loudly", () => {
  const { warnings } = withHome(
    '{"activityLimit": 10, "provider": "minimax", "model": " M3 ", "baseUrl": 7, ' +
      '"env": {"GOOD_KEY": "value", "BAD_KEY": 42}}'
  );
  const config = loadConfig(line => warnings.push(line));
  assert.equal(config.provider, "minimax");
  assert.equal(config.model, "M3", "strings are trimmed");
  assert.equal(config.baseUrl, undefined, "a number is not a URL");
  assert.deepEqual(config.env, { GOOD_KEY: "value" });
  assert.ok(warnings.some(line => /baseUrl/.test(line)));
  assert.ok(warnings.some(line => /env\.BAD_KEY/.test(line)));
});

test("saveConfig merges into the file and keeps keys it does not know", () => {
  withHome('{"activityLimit": 55, "somethingLater": true, "env": {"KEEP": "me"}}');
  saveConfig({ provider: "minimax", env: { NEW_KEY: "abc" } });

  const raw = JSON.parse(readFileSync(configPath(), "utf8"));
  assert.equal(raw.activityLimit, 55, "untouched fields survive");
  assert.equal(raw.somethingLater, true, "unknown keys survive a save from this version");
  assert.equal(raw.provider, "minimax");
  assert.deepEqual(raw.env, { KEEP: "me", NEW_KEY: "abc" }, "env merges, not replaces");

  // The file may hold a key now, so it is private even if it was not before.
  assert.equal(statSync(configPath()).mode & 0o777, 0o600);

  // null clears; absent leaves alone.
  saveConfig({ model: null, provider: null, env: { KEEP: null } });
  const cleared = JSON.parse(readFileSync(configPath(), "utf8"));
  assert.equal(cleared.provider, undefined);
  assert.deepEqual(cleared.env, { NEW_KEY: "abc" });
});

test("the config's env sits under the real environment, never over it", () => {
  withHome();
  delete process.env.AGENTBOX_TEST_FROM_CONFIG;
  process.env.AGENTBOX_TEST_FROM_SHELL = "shell";
  try {
    applyConfigEnv({
      activityLimit: 400,
      env: { AGENTBOX_TEST_FROM_CONFIG: "config", AGENTBOX_TEST_FROM_SHELL: "config" },
    });
    assert.equal(process.env.AGENTBOX_TEST_FROM_CONFIG, "config");
    assert.equal(process.env.AGENTBOX_TEST_FROM_SHELL, "shell", "an exported variable wins");
  } finally {
    delete process.env.AGENTBOX_TEST_FROM_CONFIG;
    delete process.env.AGENTBOX_TEST_FROM_SHELL;
  }
});

test("a MiniMax (global) key saved under the China name before #793 moves to the global name once; a global key wins (INV-2079)", () => {
  const names = ["MINIMAX_CODE_CN_API_KEY", "MINIMAX_CODE_GLOBAL_API_KEY", "AGENTBOX_PROVIDER"] as const;
  const previous = names.map(name => process.env[name]);
  const reset = () => { for (const name of names) delete process.env[name]; resetConfigEnvForTests(); };
  try {
    // Saved before the upgrade: the global preset's key under the China preset's name.
    reset();
    withHome(JSON.stringify({ provider: "minimax-global", env: { MINIMAX_CODE_CN_API_KEY: "old-fixture" } }));
    const lines: string[] = [];
    applyConfigEnv(loadConfig(), line => lines.push(line));
    assert.equal(resolveProvider(undefined, "minimax-global").keyEnv, "MINIMAX_CODE_GLOBAL_API_KEY");
    assert.equal(process.env.MINIMAX_CODE_GLOBAL_API_KEY, "old-fixture", "the global preset has a key again");
    assert.equal(loadConfig().env?.MINIMAX_CODE_GLOBAL_API_KEY, "old-fixture", "migrated in the file, once");
    assert.equal(loadConfig().env?.MINIMAX_CODE_CN_API_KEY, "old-fixture", "the old name is left alone");
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /MINIMAX_CODE_CN_API_KEY/);
    assert.match(lines[0]!, /MINIMAX_CODE_GLOBAL_API_KEY/);
    assert.doesNotMatch(lines[0]!, /old-fixture/, "the line names variables, never the value");
    reset();
    applyConfigEnv(loadConfig(), line => lines.push(line));
    assert.equal(lines.length, 1, "nothing left to migrate on the next start");

    // Exported in the shell rather than saved: kept working for this process, the file untouched.
    reset();
    withHome(JSON.stringify({ provider: "minimax-global" }));
    process.env.MINIMAX_CODE_CN_API_KEY = "shell-fixture";
    applyConfigEnv(loadConfig(), line => lines.push(line));
    assert.equal(process.env.MINIMAX_CODE_GLOBAL_API_KEY, "shell-fixture");
    assert.equal(loadConfig().env, undefined, "a shell secret is not copied into the file");
    assert.doesNotMatch(lines.at(-1)!, /shell-fixture/);

    // Both set: the global one wins and nothing is rewritten.
    reset();
    withHome(JSON.stringify({ provider: "minimax-global", env: { MINIMAX_CODE_CN_API_KEY: "cn-fixture", MINIMAX_CODE_GLOBAL_API_KEY: "global-fixture" } }));
    const quiet: string[] = [];
    applyConfigEnv(loadConfig(), line => quiet.push(line));
    assert.equal(process.env.MINIMAX_CODE_GLOBAL_API_KEY, "global-fixture");
    assert.equal(quiet.length, 0);

    // Another provider: a China key stays a China key.
    reset();
    withHome(JSON.stringify({ provider: "minimax", env: { MINIMAX_CODE_CN_API_KEY: "cn-fixture" } }));
    applyConfigEnv(loadConfig(), line => quiet.push(line));
    assert.equal(process.env.MINIMAX_CODE_GLOBAL_API_KEY, undefined);
    assert.equal(quiet.length, 0);
  } finally {
    reset();
    names.forEach((name, index) => { if (previous[index] !== undefined) process.env[name] = previous[index]; });
  }
});

test("provider precedence: flag beats env beats config beats default", () => {
  // The failure this ordering prevents: a restart that forgot the flag silently
  // switching to a different company's model with a credential that cannot work.
  const provider = process.env.AGENTBOX_PROVIDER;
  const baseUrl = process.env.AGENTBOX_BASE_URL;
  delete process.env.AGENTBOX_BASE_URL;
  try {
    delete process.env.AGENTBOX_PROVIDER;
    assert.equal(resolveProvider(undefined, "minimax").label, "MiniMax (China)", "config default holds");
    assert.equal(resolveProvider(undefined, undefined).label, "Anthropic", "no config, old default");

    process.env.AGENTBOX_PROVIDER = "anthropic";
    assert.equal(resolveProvider(undefined, "minimax").label, "Anthropic", "env beats config");
    assert.equal(resolveProvider("minimax", "anthropic").label, "MiniMax (China)", "flag beats both");
  } finally {
    if (provider === undefined) delete process.env.AGENTBOX_PROVIDER;
    else process.env.AGENTBOX_PROVIDER = provider;
    if (baseUrl !== undefined) process.env.AGENTBOX_BASE_URL = baseUrl;
  }
});

test("a setting that is not a number falls back to the default, loudly", () => {
  // Every tunable here used to be `Number(process.env.X ?? default)`, in forty-two places.
  // `Number("4000x")` is NaN and every comparison against NaN is false, so a typo in a value did
  // not fall back to the default — it removed the limit. AGENTBOX_MEMORY_BUDGET=4000x put the whole
  // memory file into every system prompt.
  const said: string[] = [];
  const error = console.error;
  console.error = (line: string) => said.push(line);
  try {
    process.env.AGENTBOX_TEST_NUMBER = "4000x";
    assert.equal(envNumber("AGENTBOX_TEST_NUMBER", 4_000), 4_000);
    assert.ok(
      said.some(line => /AGENTBOX_TEST_NUMBER="4000x" is not a number; using 4000/.test(line)),
      // Silence would be indistinguishable from a setting that had no effect, and the person who
      // set it would go looking for the bug in the product.
      `expected it to say so, got ${JSON.stringify(said)}`
    );

    process.env.AGENTBOX_TEST_NUMBER = "12";
    assert.equal(envNumber("AGENTBOX_TEST_NUMBER", 4_000), 12);

    // Absent and empty both mean "not set", and neither is worth a warning.
    process.env.AGENTBOX_TEST_NUMBER = "  ";
    assert.equal(envNumber("AGENTBOX_TEST_NUMBER", 7), 7);
    delete process.env.AGENTBOX_TEST_NUMBER;
    assert.equal(envNumber("AGENTBOX_TEST_NUMBER", 7), 7);
    assert.equal(said.length, 1, "one complaint, for the one unreadable value");

    // Fractions and zero are settings, not errors: 0.35 is a real default here and a port of 0
    // means "pick one".
    process.env.AGENTBOX_TEST_NUMBER = "0.35";
    assert.equal(envNumber("AGENTBOX_TEST_NUMBER", 1), 0.35);
    process.env.AGENTBOX_TEST_NUMBER = "0";
    assert.equal(envNumber("AGENTBOX_TEST_NUMBER", 5), 0);
  } finally {
    console.error = error;
    delete process.env.AGENTBOX_TEST_NUMBER;
  }
});

test("a box whose class cannot be read is treated as shared, not dropped", () => {
  // Dropping the entry would land the box on the same default, silently — the reader
  // would see "shared" either way and never learn their config was wrong. The default is
  // only honest because it is the class that promises nothing; a typo must not be able to
  // turn that into a promise, and must not be able to hide itself either.
  const { warnings } = withHome(
    JSON.stringify({
      boxes: {
        "agentbox-box": { access: "shared", group: "\u5e73\u53f0\u7ec4" },
        "agentbox-dana": { access: "private" },
        "agentbox-typo": { access: "priavte" },
      },
    })
  );
  const boxes = loadConfig(line => warnings.push(line)).boxes;
  assert.deepEqual(boxes?.["agentbox-box"], { access: "shared", group: "\u5e73\u53f0\u7ec4" });
  assert.deepEqual(boxes?.["agentbox-dana"], { access: "private" });
  assert.deepEqual(boxes?.["agentbox-typo"], { access: "shared" });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /agentbox-typo/);
});

test("startupItem can be loaded and saved", () => {
  withHome();
  assert.equal(loadConfig().startupItem, undefined);

  saveConfig({ startupItem: true });
  assert.equal(loadConfig().startupItem, true);

  // Off is kept, not deleted: the desktop shell leaves an absent key alone, so a deleted
  // false would never remove the login item from the OS.
  saveConfig({ startupItem: false });
  assert.equal(loadConfig().startupItem, false);

  saveConfig({ startupItem: true });
  assert.equal(loadConfig().startupItem, true);

  saveConfig({ startupItem: null });
  assert.equal(loadConfig().startupItem, undefined);
});


test("boxImage loads from the file and saveConfig sets and clears it (INV-856)", () => {
  // The mirror entrance for a Finder-launched app, which has no shell to export
  // AGENTBOX_IMAGE into: the field rides config.json like provider and baseUrl do.
  const { warnings } = withHome('{"activityLimit": 10, "boxImage": "mirror.example.com/lumenbox:0.3.0"}');
  const config = loadConfig(line => warnings.push(line));
  assert.equal(config.boxImage, "mirror.example.com/lumenbox:0.3.0");

  withHome('{"activityLimit": 10, "boxImage": "mirror.example.com/lumenbox:0.3.0"}');
  saveConfig({ boxImage: "mirror2.example.com/lumenbox:0.4.0" });
  assert.equal(loadConfig(() => {}).boxImage, "mirror2.example.com/lumenbox:0.4.0", "a save replaces");

  saveConfig({ boxImage: null });
  assert.equal(loadConfig(() => {}).boxImage, undefined, "null clears back to the release default");

  const raw = JSON.parse(readFileSync(configPath(), "utf8"));
  assert.equal("boxImage" in raw, false, "cleared means gone from the file, not empty");
});

test("an MCP server may be marked as not polluting memory; anything else is left out (INV-894)", () => {
  const { warnings } = withHome('{"mcpServers": {"kb": {"command": "kb", "pollutesMemory": false}, "web": {"command": "web", "pollutesMemory": "no"}}}');
  const servers = loadConfig(line => warnings.push(line)).mcpServers;
  assert.equal(servers?.kb?.pollutesMemory, false);
  assert.equal(servers?.web?.pollutesMemory, undefined, "only an explicit false is read; the default is that it pollutes");
});


test("personal allocation limits round-trip and null removes the last override", () => {
  withHome();
  saveConfig({ personalBoxQuota: 0, personBoxQuotas: { ada: 2, bob: 0 } });
  assert.equal(loadConfig().personalBoxQuota, 0);
  assert.equal(loadConfig().personBoxQuotas?.ada, 2);
  saveConfig({ personBoxQuotas: { ada: null } });
  assert.equal(loadConfig().personBoxQuotas?.ada, undefined);
  assert.equal(loadConfig().personBoxQuotas?.bob, 0);
  saveConfig({ personalBoxQuota: null, personBoxQuotas: { bob: null } });
  assert.equal(loadConfig().personalBoxQuota, undefined);
  assert.equal(loadConfig().personBoxQuotas, undefined);
});

test("malformed quota policy cannot silently become unlimited", () => {
  withHome('{"personalBoxQuota":-1,"personBoxQuotas":{"ada":"2"}}');
  const warnings: string[] = [];
  const config = loadConfig(line => warnings.push(line));
  assert.equal(config.personalBoxQuota, 0);
  assert.equal(config.personBoxQuotas?.ada, 0);
  assert.equal(warnings.length, 2);
  withHome('{"personBoxQuotas":[]}');
  assert.throws(() => loadConfig(), /repair it before allocating/);
});

test("re-applying a saved config follows the file for what the file set, and leaves the shell's own alone (INV-1268)", () => {
  withHome();
  resetConfigEnvForTests();
  for (const key of ["AGENTBOX_TEST_C1", "AGENTBOX_TEST_C2", "AGENTBOX_TEST_S1", "AGENTBOX_MODEL"]) delete process.env[key];
  const savedModel = process.env.AGENTBOX_MODEL;
  process.env.AGENTBOX_TEST_S1 = "shell";
  try {
    applyConfigEnv({ activityLimit: 400, model: "m-one", env: { AGENTBOX_TEST_C1: "one", AGENTBOX_TEST_C2: "two", AGENTBOX_TEST_S1: "config" } });
    assert.equal(process.env.AGENTBOX_MODEL, "m-one");

    // The file changes: C1 edited, C2 dropped, model changed, S1 still contested by the file.
    const { locked } = reapplyConfigEnv({ activityLimit: 400, model: "m-two", env: { AGENTBOX_TEST_C1: "one-b", AGENTBOX_TEST_S1: "config" } });
    assert.equal(process.env.AGENTBOX_TEST_C1, "one-b", "a config-owned key follows the file");
    assert.equal(process.env.AGENTBOX_TEST_C2, undefined, "a key the file dropped is removed");
    assert.equal(process.env.AGENTBOX_MODEL, "m-two", "the model is one of the file's variables");
    assert.equal(process.env.AGENTBOX_TEST_S1, "shell", "an exported variable is never overwritten");
    assert.deepEqual(locked, ["AGENTBOX_TEST_S1"], "and is reported, so the page can say so");

    // Dropping the model from the file removes the variable this process took from it.
    reapplyConfigEnv({ activityLimit: 400, env: { AGENTBOX_TEST_C1: "one-b" } });
    assert.equal(process.env.AGENTBOX_MODEL, undefined);
    // A shell key the file no longer contests is not locked.
    assert.deepEqual(reapplyConfigEnv({ activityLimit: 400, env: { AGENTBOX_TEST_S1: "shell" } }).locked, []);
  } finally {
    for (const key of ["AGENTBOX_TEST_C1", "AGENTBOX_TEST_C2", "AGENTBOX_TEST_S1"]) delete process.env[key];
    if (savedModel === undefined) delete process.env.AGENTBOX_MODEL; else process.env.AGENTBOX_MODEL = savedModel;
    resetConfigEnvForTests();
  }
});

test("turn calls can be unbounded with an independent warning or explicitly capped", () => {
  for (const calls of [0, 10, 60]) {
    const turnBudget = { calls, repeats: 3 };
    withHome(JSON.stringify({ turnBudget, turnCallWarning: 15 }));
    assert.equal(loadConfig().turnCallWarning, 15);
    assert.deepEqual(loadConfig(line => assert.fail(line)).turnBudget, turnBudget);
  }
});

test("GLM, Kimi and SiliconFlow global presets use independent keys and migrate once from China keys (INV-3358)", () => {
  const cases = [
    ["glm", "glm-global", "ZHIPU_API_KEY", "ZHIPU_GLOBAL_API_KEY"],
    ["kimi", "kimi-global", "MOONSHOT_API_KEY", "MOONSHOT_GLOBAL_API_KEY"],
    ["siliconflow", "siliconflow-global", "SILICONFLOW_API_KEY", "SILICONFLOW_GLOBAL_API_KEY"],
  ] as const;
  const allEnv = [...cases.flatMap(([, , cn, gl]) => [cn, gl]), "AGENTBOX_PROVIDER"];
  const previous = allEnv.map(name => process.env[name]);
  const reset = () => { for (const name of allEnv) delete process.env[name]; resetConfigEnvForTests(); };
  try {
    for (const [cnProv, glProv, cnKey, glKey] of cases) {
      reset();
      assert.equal(resolveProvider(cnProv).keyEnv, cnKey);
      assert.equal(resolveProvider(glProv).keyEnv, glKey);

      withHome(JSON.stringify({ provider: glProv, env: { [cnKey]: "saved-cn" } }));
      const lines: string[] = [];
      applyConfigEnv(loadConfig(), line => lines.push(line));
      assert.equal(process.env[glKey], "saved-cn", `${glProv} inherits migrated key once`);
      assert.equal(loadConfig().env?.[glKey], "saved-cn");
      assert.equal(loadConfig().env?.[cnKey], "saved-cn", "China key stays intact");
      assert.equal(lines.length, 1);
      assert.doesNotMatch(lines[0]!, /saved-cn/);

      // One-time migration completion marker: deleting the global key and restarting does NOT re-copy the China key.
      saveConfig({ env: { [glKey]: null } });
      assert.equal(loadConfig().env?.[glKey], undefined);
      reset();
      const afterDelete: string[] = [];
      applyConfigEnv(loadConfig(), line => afterDelete.push(line));
      assert.equal(process.env[glKey], undefined, `${glProv} must not re-copy ${cnKey} after explicit removal`);
      assert.equal(loadConfig().env?.[glKey], undefined);
      assert.equal(afterDelete.length, 0);

      // Shell env aliases in-process without persisting to disk, and an explicit saved global key hot-overrides the alias.
      reset();
      withHome(JSON.stringify({ provider: glProv }));
      process.env[cnKey] = "shell-cn";
      applyConfigEnv(loadConfig(), () => {});
      assert.equal(process.env[glKey], "shell-cn");
      assert.equal(loadConfig().env, undefined);
      saveConfig({ env: { [glKey]: "saved-global" } });
      const { locked } = reapplyConfigEnv(loadConfig());
      assert.deepEqual(locked, [], "temporary migration alias must not lock an explicit saved global key");
      assert.equal(process.env[glKey], "saved-global", "hot-saved global key replaces compatibility alias immediately");

      // A real user-exported global shell variable still wins and is reported as locked.
      reset();
      process.env[glKey] = "real-shell-global";
      withHome(JSON.stringify({ provider: glProv, env: { [glKey]: "saved-global" } }));
      applyConfigEnv(loadConfig(), () => {});
      assert.equal(process.env[glKey], "real-shell-global");
      assert.deepEqual(reapplyConfigEnv(loadConfig()).locked, [glKey]);

      // Explicit global key always wins; China preset does not copy into global.
      reset();
      withHome(JSON.stringify({ provider: cnProv, env: { [cnKey]: "only-cn" } }));
      applyConfigEnv(loadConfig(), () => {});
      assert.equal(process.env[glKey], undefined);
    }
  } finally {
    reset();
    allEnv.forEach((name, idx) => { if (previous[idx] !== undefined) process.env[name] = previous[idx]; });
  }
});
