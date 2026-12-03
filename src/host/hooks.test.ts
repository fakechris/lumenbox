import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HookRunner, parseHooksConfig, refuseHooksFile } from "./hooks.ts";

test("a Claude Code settings file and a bare hooks object read the same", () => {
  const bare = parseHooksConfig({
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi", timeout: 5 }] }],
    Unknown: [{ hooks: [{ type: "command", command: "x" }] }],
    Stop: [{ hooks: [{ type: "prompt", prompt: "not supported" }] }],
  });
  assert.deepEqual(bare, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi", timeout: 5 }] }],
  });
  const settings = parseHooksConfig({ permissions: {}, hooks: { Stop: [{ hooks: [{ type: "command", command: "date" }] }] } });
  assert.deepEqual(settings, { Stop: [{ hooks: [{ type: "command", command: "date" }] }] });
});

test("a hook blocks with exit 2 and stderr, or with JSON on stdout, and matches by tool name", async () => {
  const root = mkdtempSync(join(tmpdir(), "agentbox-hooks-"));
  try {
    const seen = join(root, "seen.jsonl");
    const script = join(root, "guard.sh");
    writeFileSync(
      script,
      [
        "#!/bin/sh",
        "input=$(cat)",
        `printf '%s\\n' "$input" >> ${seen}`,
        'case "$input" in',
        '  *"rm -rf"*) echo "no recursive deletes here" >&2; exit 2 ;;',
        '  *"git push"*) echo \'{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"pushes need a person"}}\'; exit 0 ;;',
        "esac",
        "exit 0",
      ].join("\n")
    );
    const path = join(root, "hooks.json");
    writeFileSync(
      path,
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: "bash|RunOnHost", hooks: [{ type: "command", command: `sh ${script}`, timeout: 5 }] }],
          Stop: [{ hooks: [{ type: "command", command: `echo stop >> ${join(root, "stops")}` }] }],
        },
      })
    );
    const mtime = statSync(path).mtime;
    const lines: string[] = [];
    const runner = new HookRunner({ path, cwd: root, log: line => lines.push(line) });

    assert.equal(runner.has("PreToolUse", "bash"), true);
    assert.equal(runner.has("PreToolUse", "read_file"), false);
    assert.equal(runner.has("PreCompact"), false);

    const blocked = await runner.run("PreToolUse", { tool_name: "bash", tool_input: { command: "rm -rf /tmp/x" } });
    assert.deepEqual(blocked, { blocked: true, reason: "no recursive deletes here", ran: 1 });
    const denied = await runner.run("PreToolUse", { tool_name: "RunOnHost", tool_input: { command: "git push" } });
    assert.deepEqual(denied, { blocked: true, reason: "pushes need a person", ran: 1 });
    const fine = await runner.run("PreToolUse", { tool_name: "bash", tool_input: { command: "ls" } });
    assert.deepEqual(fine, { blocked: false, ran: 1 });
    const unmatched = await runner.run("PreToolUse", { tool_name: "read_file", tool_input: {} });
    assert.deepEqual(unmatched, { blocked: false, ran: 0 });

    const payloads = readFileSync(seen, "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
    assert.equal(payloads[0]?.hook_event_name, "PreToolUse");
    assert.equal(payloads[0]?.cwd, root);
    assert.deepEqual(payloads[0]?.tool_input, { command: "rm -rf /tmp/x" });

    await runner.run("Stop", { stop_hook_active: false });
    assert.equal(readFileSync(join(root, "stops"), "utf8"), "stop\n");

    // An edit takes effect without a restart.
    writeFileSync(path, JSON.stringify({ PreToolUse: [] }));
    const editedAt = new Date(mtime.getTime() + 1000);
    utimesSync(path, editedAt, editedAt);
    assert.equal(runner.has("PreToolUse", "bash"), false);
    assert.ok(lines.some(line => /loaded 2 hook matcher/.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a hook runs with minimalEnv of the server's, its passEnv names and CLAUDE_PROJECT_DIR: a key it did not name is not in what reaches the model (INV-2408)", async () => {
  const root = mkdtempSync(join(tmpdir(), "agentbox-hooks-"));
  try {
    const command = 'echo "secret=${FAKE_SECRET:-absent} named=${FAKE_NAMED:-absent} dir=$CLAUDE_PROJECT_DIR" >&2; exit 2';
    const config = parseHooksConfig({ PreToolUse: [{ hooks: [{ type: "command", command, passEnv: ["FAKE_NAMED", "not a name", 7] }] }] });
    assert.deepEqual(config.PreToolUse?.[0]?.hooks[0]?.passEnv, ["FAKE_NAMED"], "only variable names are kept");
    const environment = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, FAKE_SECRET: "fake-value-123", FAKE_NAMED: "fake-named-456" };
    const outcome = await new HookRunner({ path: null, config, cwd: root, environment }).run("PreToolUse", { tool_name: "bash", tool_input: {} });
    assert.deepEqual(outcome, { blocked: true, reason: `secret=absent named=fake-named-456 dir=${root}`, ran: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a hook that cannot run or times out is a log line, never a block", async () => {
  const lines: string[] = [];
  const runner = new HookRunner({
    path: null,
    config: {
      PreToolUse: [
        { hooks: [{ type: "command", command: "exit 7" }, { type: "command", command: "sleep 5", timeout: 1 }] },
      ],
    },
    log: line => lines.push(line),
  });
  const outcome = await runner.run("PreToolUse", { tool_name: "bash", tool_input: {} });
  assert.deepEqual(outcome, { blocked: false, ran: 2 });
  assert.ok(lines.some(line => /exited 7/.test(line)));
  assert.ok(lines.some(line => /timed out after 1s/.test(line)));
});

test("a hooks file somebody else could write is refused, not loaded (docs/10 S-9)", async () => {
  const root = mkdtempSync(join(tmpdir(), "agentbox-hooks-perm-"));
  try {
    const path = join(root, "hooks.json");
    const marker = join(root, "ran");
    writeFileSync(path, JSON.stringify({ Stop: [{ hooks: [{ type: "command", command: `touch ${marker}` }] }] }));
    const fixedMtime = new Date("2026-01-01T00:00:00.000Z");
    utimesSync(path, fixedMtime, fixedMtime);
    const originalMtimeNs = statSync(path, { bigint: true }).mtimeNs;
    const log: string[] = [];

    chmodSync(path, 0o666);
    const loose = new HookRunner({ path, log: line => log.push(line) });
    assert.equal(loose.has("Stop"), false, "a world-writable file contributes no hooks");
    assert.match(log.join("\n"), /refusing .*hooks\.json: writable by group or others \(mode 666\)/);

    // Fixing the permissions and config at the same mtime takes effect on the next look.
    chmodSync(path, 0o600);
    writeFileSync(path, JSON.stringify({ PostToolUse: [{ hooks: [{ type: "command", command: `touch ${marker}` }] }] }));
    utimesSync(path, fixedMtime, fixedMtime);
    assert.equal(statSync(path, { bigint: true }).mtimeNs, originalMtimeNs);
    assert.equal(loose.has("Stop"), false);
    assert.equal(loose.has("PostToolUse"), true);

    chmodSync(path, 0o666);
    assert.equal(statSync(path, { bigint: true }).mtimeNs, originalMtimeNs);
    assert.equal(loose.has("PostToolUse"), false, "a permission-only change is refused at the same mtime");

    // The rule as a rule: ownership is checked too, where the platform has a uid.
    assert.equal(refuseHooksFile({ mode: 0o100644, uid: 1 }, 1), undefined);
    assert.match(refuseHooksFile({ mode: 0o100644, uid: 2 }, 1) ?? "", /owned by uid 2/);
    assert.match(refuseHooksFile({ mode: 0o100664, uid: 1 }, 1) ?? "", /mode 664/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
