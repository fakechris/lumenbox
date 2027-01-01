/**
 * Tests for shell session state.
 *
 * These run bash on the host rather than in the box, which is fine: the behaviour
 * under test is the session wrapper, not the container.
 *
 * The bug being pinned down is silent. With a fresh shell per call, `cd build`
 * followed by `make` runs the build somewhere else entirely and the model has no
 * way to notice.
 */

import fs from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { BoundedOutput, SPILL_AT_BYTES, MAX_OUTPUT_BYTES, MAX_TIMEOUT_MS, runShell } from "./shell-service.ts";
import { JobService } from "./job-service.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function cleanup(key: string): void {
  for (const suffix of ["cwd", "vars"]) {
    rmSync(`/tmp/boxd-session-${key}.${suffix}`, { force: true });
  }
}

test("working directory persists across calls in a session", async () => {
  const session = "test-cwd";
  cleanup(session);
  try {
    const first = await runShell({ command: "cd /tmp && pwd", session });
    assert.equal(first.stdout.trim(), "/tmp");
    assert.equal(first.exit_code, 0);

    const second = await runShell({ command: "pwd", session });
    assert.equal(second.stdout.trim(), "/tmp", "the cd must still be in effect");
  } finally {
    cleanup(session);
  }
});

test("exported variables persist across calls in a session", async () => {
  const session = "test-env";
  cleanup(session);
  try {
    await runShell({ command: "export MARKER=hello", session });
    const result = await runShell({ command: 'echo "[$MARKER]"', session });
    assert.equal(result.stdout.trim(), "[hello]");
  } finally {
    cleanup(session);
  }
});

test("sessions are isolated from each other", async () => {
  const a = "test-iso-a";
  const b = "test-iso-b";
  cleanup(a);
  cleanup(b);
  try {
    await runShell({ command: "cd /tmp && export SECRET=fromA", session: a });

    const leak = await runShell({ command: 'pwd; echo "[$SECRET]"', session: b });
    assert.doesNotMatch(leak.stdout, /fromA/, "one agent must not see another's env");
    assert.doesNotMatch(
      leak.stdout.split("\n")[0] ?? "",
      /^\/tmp$/,
      "nor inherit its working directory"
    );
  } finally {
    cleanup(a);
    cleanup(b);
  }
});

test("state is saved even when the command exits early", async () => {
  const session = "test-trap";
  cleanup(session);
  try {
    // An explicit `exit` would skip a trailing save; an EXIT trap does not.
    await runShell({ command: "cd /tmp; export KEPT=yes; exit 3", session });
    const result = await runShell({ command: 'pwd; echo "[$KEPT]"', session });
    assert.match(result.stdout, /\/tmp/);
    assert.match(result.stdout, /\[yes\]/);
  } finally {
    cleanup(session);
  }
});

test("an explicit cwd overrides the remembered directory", async () => {
  const session = "test-explicit";
  cleanup(session);
  try {
    await runShell({ command: "cd /tmp && pwd", session });
    const result = await runShell({ command: "pwd", session, cwd: "/" });
    assert.equal(result.stdout.trim(), "/");
  } finally {
    cleanup(session);
  }
});

test("a session key cannot escape its state path", async () => {
  // A traversal attempt must be sanitized rather than writing outside /tmp.
  const result = await runShell({
    command: "echo ok",
    session: "../../etc/passwd",
  });
  assert.equal(result.stdout.trim(), "ok");
  assert.equal(result.exit_code, 0);
  // The sanitized key keeps only safe characters, so nothing outside /tmp is touched.
  cleanup("etcpasswd");
});

test("sessionless calls still work and honour cwd", async () => {
  const result = await runShell({ command: "pwd", cwd: "/tmp" });
  // Compare resolved paths: on macOS /tmp is a symlink to /private/tmp, and
  // spawning with `cwd` yields the physical path while `cd` keeps the logical one.
  assert.equal(realpathSync(result.stdout.trim()), realpathSync("/tmp"));
});

test("a failing command reports its exit code without throwing", async () => {
  const result = await runShell({ command: "echo out; echo err >&2; exit 7" });
  assert.equal(result.exit_code, 7);
  assert.match(result.stdout, /out/);
  assert.match(result.stderr, /err/);
  assert.equal(result.timed_out, false);
});

test("a hanging command is killed and reported as timed out", async () => {
  const result = await runShell({ command: "sleep 30", timeout_ms: 700 });
  assert.equal(result.timed_out, true);
  assert.notEqual(result.exit_code, 0);
});

test("a timeout longer than the box allows is capped, and the result says so", async () => {
  // It used to be clamped in silence: a caller asking for an hour was killed at ten minutes with
  // nothing to distinguish that from the command crashing on its own.
  const result = await runShell({ command: "true", timeout_ms: 60 * 60_000 });
  assert.equal(result.timeout_ms, MAX_TIMEOUT_MS);

  const asked = await runShell({ command: "true", timeout_ms: 700 });
  assert.equal(asked.timeout_ms, 700, "a timeout inside the cap is the one applied");

  const defaulted = await runShell({ command: "true" });
  assert.equal(defaulted.timeout_ms, 120_000);
});


test("output is capped as it arrives, not after the whole stream is held", () => {
  // The cap used to be applied at the end, over everything the process had written: every chunk was
  // retained, then concatenated and truncated. So it bounded the *result* and not the memory, and a
  // runaway logger could take the container's whole allowance and kill the daemon before it had
  // anything to return — which reads as the box crashing rather than as a command being too noisy.
  //
  // Asserted on what is retained rather than on process memory: a memory-delta measurement here
  // depends on when GC runs and was flaky enough to be worse than no test.
  const output = new BoundedOutput();
  const chunk = Buffer.alloc(1024 * 1024, 0x78); // 1 MiB at a time
  for (let index = 0; index < 64; index++) output.push(chunk);

  assert.ok(output.retained() <= MAX_OUTPUT_BYTES, `retained ${output.retained()} bytes`);
  assert.equal(output.retained() + output.discarded(), 64 * 1024 * 1024, "every byte is accounted for");

  const text = output.toString("stdout");
  assert.match(text, /\[stdout truncated: \d+ bytes omitted from middle\]/);
  assert.ok(text.length < MAX_OUTPUT_BYTES + 200);

  // Under the cap nothing is dropped and nothing is appended.
  const small = new BoundedOutput();
  small.push(Buffer.from("hello"));
  assert.equal(small.discarded(), 0);
  assert.equal(small.toString("stdout"), "hello");
});

test("a descendant that escapes the kill does not wedge the request", async () => {
  // `close` fires when every inherited stdout/stderr descriptor is closed, not when the command
  // exits — and a descendant can leave the process group with setsid and keep those descriptors
  // open. The group kill does not reach it, so the request stayed pending far past its own ceiling:
  // measured in a real container, `setsid sh -c "sleep 30"` held /exec open for the full thirty
  // seconds after a kill at 1.5s.
  const started = Date.now();
  // An empty HOME, because the service runs a *login* shell (`bash -lc`) — right in the
  // box, where the agent should get the box's environment, and wrong here: on a
  // developer's machine it sources their profile, and this test then asserts against a
  // stderr full of somebody's unrelated shell errors. Cost three runs on 2026-09-15
  // before it was worth fixing.
  const quietHome = tempDir("agentbox-shell-home-");
  const result = await runShell({
    // A detached child inheriting stdout: `detached` is setsid, so it leaves the process group and
    // keeps the pipe open after the group is killed. Written through node because `setsid` as a
    // command is not portable, and this test has to run on a developer's machine too.
    command:
      `node -e "require('child_process').spawn('sleep',['30'],` +
      `{detached:true,stdio:['ignore','inherit','inherit']}).unref()"; sleep 30`,
    // Long enough for node to have started the grandchild before the kill lands. At 600ms
    // this raced its own setup under a loaded machine: node had not spawned yet, nothing
    // inherited the pipes, and the run ended as an ordinary timeout with no escapee — the
    // test then failed for the one reason it is not about.
    timeout_ms: 2_500,
    env: { HOME: quietHome },
  });
  const took = Date.now() - started;

  assert.equal(result.timed_out, true);
  assert.ok(took < 10_000, `it answered in ${took}ms rather than waiting on the escapee`);
  // And says so, because "timed out" alone would suggest everything it started is gone.
  assert.match(result.stderr, /left the process group and is still running/);
  assert.match(result.stderr, /it was not stopped/);
  rmSync(quietHome, { recursive: true, force: true });
});

test("output too big to show is kept on disk, and the notice says where", async () => {
  const dir = tempDir("agentbox-spool-");
  try {
    const out = new BoundedOutput(dir, "big.out.log");
    // Well past what a tool result shows, nowhere near the daemon's own memory cap —
    // the band where output used to be discarded upstream with nothing behind it.
    const line = Buffer.from(`${"x".repeat(999)}\n`);
    const pushes = 60;
    for (let n = 0; n < pushes; n++) out.push(line);
    out.close();

    assert.equal(out.discarded(), 0, "nothing was dropped here; it is simply unshowable");
    const notice = out.toString("stdout");
    assert.match(notice, /full output kept:/, "and it still says where the whole thing is");
    assert.equal(
      statSync(join(dir, "big.out.log")).size,
      pushes * line.length,
      "the spool is the whole output"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only a complete spool gets a full-output receipt, even after a disk failure", (t) => {
  const dir = tempDir("agentbox-spool-failure-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prefix = Buffer.alloc(SPILL_AT_BYTES, "x");
  const write = fs.writeSync;
  for (const mode of ["backfill", "later", "short", "zero", "close", "healthy"]) {
    const out = new BoundedOutput(dir, mode);
    out.push(prefix);
    let writes = 0;
    const close = fs.closeSync;
    const closed: number[] = [];
    const closer = t.mock.method(fs, "closeSync", (fd: number) => {
      close(fd);
      closed.push(fd);
      if (mode === "close") throw Error("flush failed");
    });
    const writer = t.mock.method(fs, "writeSync", (fd: number, data: Buffer) => {
      writes++;
      if (mode === "backfill" || (mode === "later" && writes === 3)) throw Error("disk full");
      if (mode === "zero") return 0;
      return write(fd, mode === "short" ? data.subarray(0, 101) : data);
    });
    try {
      for (const chunk of ["start", "middle", "end"]) out.push(Buffer.from(chunk));
      out.close();
      out.close();
    } finally {
      writer.mock.restore();
      closer.mock.restore();
    }
    const preview = out.toString("stdout");
    assert.ok(preview.includes("startmiddleend"), mode);
    assert.equal(closed.length, 1, mode);
    if (mode === "short" || mode === "healthy") {
      assert.match(preview, /full output kept:/);
      assert.equal(readFileSync(join(dir, mode), "utf8"), prefix.toString() + "startmiddleend");
    } else {
      assert.doesNotMatch(preview, /full output kept:/);
      assert.match(preview, /full output unavailable/);
    }
  }
});

test("a command small enough to show writes no spool file at all", () => {
  const dir = tempDir("agentbox-spool-");
  try {
    const out = new BoundedOutput(dir, "small.out.log");
    out.push(Buffer.from("two lines\nof output\n"));
    out.close();
    assert.equal(out.discarded(), 0);
    assert.doesNotMatch(out.toString("stdout"), /full output kept:/);
    assert.equal(existsSync(join(dir, "small.out.log")), false, "no fd for an ordinary ls");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("yesterday's spool is reaped; today's is left alone", async () => {
  const { reapSpool } = await import("./shell-service.ts");
  const dir = tempDir("agentbox-spool-");
  try {
    writeFileSync(join(dir, "old.log"), "x");
    writeFileSync(join(dir, "new.log"), "x");
    const old = Date.now() / 1000 - 48 * 3600;
    utimesSync(join(dir, "old.log"), old, old);

    assert.equal(reapSpool(dir), 1);
    assert.equal(existsSync(join(dir, "old.log")), false);
    assert.equal(existsSync(join(dir, "new.log")), true, "evidence for a live turn stays");
    assert.equal(reapSpool(join(dir, "not-a-directory")), 0, "a missing spool is not an error");

    // Past the size ceiling the oldest go first, whatever their age — but never one a command may still be writing (INV-1558).
    const now = Date.now();
    for (const [name, hoursAgo] of [["a.out.log", 3], ["b.out.log", 2], ["c.out.log", 0.05]] as const) {
      writeFileSync(join(dir, name), Buffer.alloc(1000));
      utimesSync(join(dir, name), (now - hoursAgo * 3_600_000) / 1000, (now - hoursAgo * 3_600_000) / 1000);
    }
    rmSync(join(dir, "new.log"));
    assert.equal(reapSpool(dir, undefined, 500, now), 2, "the two oldest go; the three-minute-old one stays though the total is still over");
    assert.equal(existsSync(join(dir, "c.out.log")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pinned per-call variable reaches the command and wins over the session, but is not remembered by it (INV-784)", async () => {
  const session = `pinned-${Date.now()}`;
  const first = await runShell({ command: "echo \"[$AGENTBOX_CALL]\"; export AGENTBOX_CALL=stale", session }, { AGENTBOX_CALL: "tok_1" });
  assert.equal(first.stdout.trim(), "[tok_1]");
  const second = await runShell({ command: "echo \"[$AGENTBOX_CALL]\"", session }, { AGENTBOX_CALL: "tok_2" });
  assert.equal(second.stdout.trim(), "[tok_2]", "this call's token, not the one the session saved");
  const third = await runShell({ command: "echo \"[$AGENTBOX_CALL]\"", session });
  assert.equal(third.stdout.trim(), "[]", "a call token does not outlive its call");
});

// INV-2496: a secret the person let an agent's sandbox use reaches that one command — its environment, and its stdin when
// asked — and nothing the box keeps afterwards: not the session's saved variables, not a job's record. A stale export of
// the same name in the session does not replace it, and the script the shell runs carries only the name.
test("a secret given to one command reaches it, on stdin too, and neither the session file nor a job's record keeps it (INV-2496)", async () => {
  const FAKE = "FAKE-KEY-0123456789abcdef";
  const session = `own-${Date.now()}`;
  const files = () => readdirSync("/tmp").filter(name => name.startsWith(`boxd-session-${session.replace(/[^A-Za-z0-9_-]/g, "")}`)).map(name => join("/tmp", name));
  try {
    await runShell({ command: "export ACME_KEY=stale-from-before; export KEPT=yes", session });
    const used = await runShell({ command: "echo \"[${#ACME_KEY}]\"; read -r line; echo \"[${#line}]\"; [ \"$line\" = \"$ACME_KEY\" ] && echo same", session, env: { ACME_KEY: FAKE }, stdin_env: "ACME_KEY" });
    assert.equal(used.stdout.trim(), `[${FAKE.length}]\n[${FAKE.length}]\nsame`, "the value, not the stale export; and the same value on stdin");
    const after = await runShell({ command: "echo \"[$ACME_KEY][$KEPT]\"", session });
    assert.equal(after.stdout.trim(), "[][yes]", "the next command does not have it; the rest of the session is kept");
    assert.ok(files().length > 0, "the session was saved");
    for (const file of files()) assert.ok(!readFileSync(file, "utf8").includes(FAKE), `${file} never holds the value`);
    // Without `stdin_env`, stdin ends at once: a reader sees what /dev/null would give it.
    assert.equal((await runShell({ command: "cat; echo end", env: { ACME_KEY: FAKE } })).stdout.trim(), "end");
    // A job: the value is in its environment while it runs, and in none of the files the job service writes.
    const dir = tempDir("boxd-jobs-secret-");
    try {
      const jobs = new JobService(dir);
      const started = jobs.start({ command: "test -n \"$ACME_KEY\" && echo has-it", env: { ACME_KEY: FAKE }, nice: 0, scrubbedEnv: {} });
      const done = await jobs.wait({ job_id: started.job_id, timeout_ms: 10_000 });
      assert.match(done?.tail ?? "", /has-it/);
      for (const name of readdirSync(dir)) assert.ok(!readFileSync(join(dir, name), "utf8").includes(FAKE), `${name} never holds the value`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    for (const file of files()) rmSync(file, { force: true });
  }
});

test("a command past its foreground window runs on as a job, with what it said so far and no kill (INV-1461)", async () => {
  const adopted: { command: string; head: string }[] = [];
  const result = await runShell(
    // A window wide enough for a shell to start under a loaded parallel run; 200 ms was not (it flaked under npm run check).
    { command: "echo first; sleep 2; echo second", foreground_ms: 1_000, timeout_ms: 5_000 },
    {},
    input => {
      adopted.push({ command: input.command, head: input.head.toString("utf8") });
      // The adopter keeps the child; here it just waits for it to prove nothing killed it.
      input.child.stdout?.resume();
      input.child.stderr?.resume();
      return { job_id: "job-0123abcd", pid: input.child.pid ?? -1, log_path: "/tmp/job-0123abcd.log" };
    }
  );
  assert.equal(result.still_running?.job_id, "job-0123abcd");
  assert.equal(result.exit_code, -1);
  assert.equal(result.timed_out, false);
  assert.match(result.stdout, /first/);
  assert.doesNotMatch(result.stdout, /second/);
  assert.equal(adopted.length, 1);
  assert.match(adopted[0]!.head, /first/);
  // Without an adopter the window means nothing: the command is simply waited for.
  const plain = await runShell({ command: "echo whole", foreground_ms: 50, timeout_ms: 5_000 });
  assert.equal(plain.still_running, undefined);
  assert.match(plain.stdout, /whole/);
});

test("wrapped previews retain real stream ends without splitting UTF-8 or altering the spool", () => {
  const dir = tempDir("preview-");
  try {
    const out = new BoundedOutput(dir, "stream");
    const data = Buffer.from("首" + "😀甲".repeat(950000) + "末尾错误");
    for (let i = 0; i < data.length; i += 8191) out.push(data.subarray(i, i + 8191));
    out.close();
    const preview = out.toString("stderr");
    assert.ok(preview.startsWith("首") && preview.includes("末尾错误"));
    assert.ok(!preview.includes("�"));
    assert.deepEqual(readFileSync(join(dir, "stream")), data);
    assert.equal(out.retained() + out.discarded(), data.length);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
