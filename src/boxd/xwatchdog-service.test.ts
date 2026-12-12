import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { XWatchdogService } from "./xwatchdog-service.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("XWatchdogService handles missing files gracefully in fallback", async () => {
  const dir = tempDir("xwatchdog-test-");
  try {
    const service = new XWatchdogService({
      execLogPath: join(dir, "nonexistent-exec.log"),
      guiLogPath: join(dir, "nonexistent-gui.log"),
      daemonUrl: "http://127.0.0.1:49999", // non-existent
    });

    const result = await service.events(0, 50);
    assert.equal(result.events.length, 0);
    assert.equal(result.next_seq, 0);
    assert.equal(result.has_more, false);
    // The daemon did not answer: on a box that can sudo, that is a high-risk signal, not silence.
    assert.equal(result.daemon_up, false);
    assert.equal(result.at_risk, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("XWatchdogService parses exec commands and window-focus, and carries no typed content", async () => {
  const dir = tempDir("xwatchdog-test-");
  try {
    const execPath = join(dir, "exec.log");
    const guiPath = join(dir, "gui.log");

    writeFileSync(
      execPath,
      [
        "time=2026-09-09 09:30:00 | uid=1000 | user=box | tty=/dev/pts/0 | pwd=/home/box/work | pid=101 | ppid=100 | cmd=ls -la",
        "time=2026-09-09 09:30:10 | uid=1000 | user=box | tty=/dev/pts/0 | pwd=/home/box/work | pid=105 | ppid=100 | cmd=git status",
      ].join("\n") + "\n"
    );

    writeFileSync(
      guiPath,
      [
        JSON.stringify({
          time: "2026-09-09T09:30:05.000Z",
          type: "window_focus",
          display: 1,
          window: "Terminal",
          detail: { from: "Desktop" },
        }),
        // A leftover keystroke line from an older, content-capturing build must be dropped on read,
        // so a rebuilt box stops surfacing anything that was typed.
        JSON.stringify({
          time: "2026-09-09T09:30:06.000Z",
          type: "gui_input",
          display: 1,
          window: "Terminal",
          detail: { text: "hunter2" },
        }),
        JSON.stringify({
          time: "2026-09-09T09:30:15.000Z",
          type: "window_focus",
          display: 1,
          window: "Chromium",
          detail: { from: "Terminal" },
        }),
      ].join("\n") + "\n"
    );

    const service = new XWatchdogService({
      execLogPath: execPath,
      guiLogPath: guiPath,
      daemonUrl: "http://127.0.0.1:49998", // unreachable daemon
    });

    // The dropped gui_input line leaves four accepted events: two exec, two window_focus.
    const all = await service.events(0, 10);
    assert.equal(all.events.length, 4);
    assert.equal(all.has_more, false);
    const types = all.events.map(e => e.type).sort();
    assert.deepEqual(types, ["exec", "exec", "window_focus", "window_focus"]);
    // Nothing typed survives: no event carries a text/keystroke field.
    for (const e of all.events) {
      assert.ok(!("text" in e.detail), `event ${e.type} must not carry typed text`);
    }
    const cmds = all.events.filter(e => e.type === "exec").map(e => e.detail["cmd"]).sort();
    assert.deepEqual(cmds, ["git status", "ls -la"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("XWatchdogService proxies to native Go daemon if running", async () => {
  const fakeDaemon = createServer((req, res) => {
    if (req.url?.startsWith("/events")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          events: [
            {
              seq: 1,
              type: "exec",
              time: "2026-09-09T09:30:00Z",
              detail: { cmd: "uname -a" },
            },
          ],
          next_seq: 1,
          has_more: false,
        })
      );
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>(resolve => fakeDaemon.listen(0, "127.0.0.1", resolve));
  const port = (fakeDaemon.address() as { port: number }).port;

  try {
    const service = new XWatchdogService({
      daemonUrl: `http://127.0.0.1:${port}`,
    });

    const result = await service.events(0, 10);
    assert.equal(result.events.length, 1);
    assert.ok(result.events[0]);
    assert.equal(result.events[0].detail["cmd"], "uname -a");
    assert.equal(result.next_seq, 1);
  } finally {
    fakeDaemon.close();
  }
});

test("XWatchdogService classifies sources (user, agent, system) and detects supervisor probes", async () => {
  const dir = tempDir("xwatchdog-source-test-");
  try {
    const execPath = join(dir, "exec.log");
    const guiPath = join(dir, "gui.log");

    writeFileSync(
      execPath,
      [
        // User command from interactive terminal (pts)
        "time=2026-09-09 09:30:00 | uid=1000 | user=box | tty=/dev/pts/0 | pwd=/home/box/work | pid=101 | ppid=100 | cmd=vim main.ts",
        // System supervisor probes
        "time=2026-09-09 09:30:01 | uid=1000 | user=box | tty=none | pwd=/home/box | pid=102 | ppid=100 | cmd=pgrep -f -- pcmanfm --desktop",
        "time=2026-09-09 09:30:02 | uid=1000 | user=box | tty=none | pwd=/home/box | pid=103 | ppid=100 | cmd=tr \\0 \\n",
        "time=2026-09-09 09:30:03 | uid=1000 | user=box | tty=none | pwd=/home/box | pid=104 | ppid=100 | cmd=grep -Fqx DISPLAY=:1",
        // The container health probe's own exec line (raw exec.log fallback path)
        "time=2026-09-09 09:30:03 | uid=0 | user=root | tty=(none) | pwd=/home/box/work | pid=105 | ppid=100 | cmd=/usr/local/bin/box-healthcheck",
        // Agent shell execution and child command
        "time=2026-09-09 09:30:04 | uid=1000 | user=box | tty=none | pwd=/home/box/work | pid=200 | ppid=100 | cmd=nice -n 19 /bin/bash -lc echo hello",
        "time=2026-09-09 09:30:05 | uid=1000 | user=box | tty=none | pwd=/home/box/work | pid=201 | ppid=200 | cmd=git commit -m done",
      ].join("\n") + "\n"
    );

    writeFileSync(
      guiPath,
      [
        JSON.stringify({
          time: "2026-09-09T09:30:00.500Z",
          type: "window_focus",
          display: 1,
          window: "Terminal",
          detail: { to: "Terminal" },
        }),
      ].join("\n") + "\n"
    );

    const service = new XWatchdogService({
      execLogPath: execPath,
      guiLogPath: guiPath,
      daemonUrl: "http://127.0.0.1:49997",
    });

    const res = await service.events(0, 20);
    assert.equal(res.events.length, 8);

    const userEvents = res.events.filter(e => e.source === "user");
    assert.equal(userEvents.length, 2); // vim main.ts (pts) and Terminal window_focus

    const systemEvents = res.events.filter(e => e.source === "system");
    assert.equal(systemEvents.length, 4); // pgrep pcmanfm, tr \0 \n, grep DISPLAY, box-healthcheck self-exec
    for (const se of systemEvents) {
      assert.equal(se.probe, true);
    }

    const agentEvents = res.events.filter(e => e.source === "agent");
    assert.equal(agentEvents.length, 2); // nice -n 19 bash, and child git commit
    assert.equal(agentEvents[0]?.detail["cmd"], "nice -n 19 /bin/bash -lc echo hello");
    assert.equal(agentEvents[1]?.detail["cmd"], "git commit -m done");
    for (const ae of agentEvents) {
      assert.notEqual(ae.probe, true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("XWatchdogService queries tail from daemon and fallback files", async () => {
  let requestedUrl = "";
  const fakeDaemon = createServer((req, res) => {
    requestedUrl = req.url ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        events: [
          {
            seq: 42,
            type: "exec",
            time: "2026-09-09T09:30:00Z",
            detail: { cmd: "top" },
          },
        ],
        next_seq: 42,
        has_more: false,
      })
    );
  });

  await new Promise<void>(resolve => fakeDaemon.listen(0, "127.0.0.1", resolve));
  const port = (fakeDaemon.address() as { port: number }).port;

  try {
    const service = new XWatchdogService({
      daemonUrl: `http://127.0.0.1:${port}`,
    });

    const result = await service.events(0, 50, true);
    assert.ok(requestedUrl.includes("tail=1"), `expected url to have tail=1, got ${requestedUrl}`);
    assert.equal(result.events.length, 1);
    assert.equal(result.events[0]?.detail["cmd"], "top");
    assert.equal(result.next_seq, 42);
  } finally {
    fakeDaemon.close();
  }

  // Fallback tail test
  const dir = tempDir("xwatchdog-tail-test-");
  try {
    const eventsPath = join(dir, "events.jsonl");
    const lines = [];
    for (let i = 1; i <= 20; i++) {
      lines.push(
        JSON.stringify({
          time: `2026-09-09T09:30:${i < 10 ? "0" + i : i}.000Z`,
          type: "exec",
          source: "user",
          detail: { cmd: `cmd-${i}` },
        })
      );
    }
    writeFileSync(eventsPath, lines.join("\n") + "\n");

    const fileService = new XWatchdogService({
      eventsLogPath: eventsPath,
      daemonUrl: "http://127.0.0.1:49996", // unreachable
    });

    const tailResult = await fileService.events(0, 5, true);
    assert.equal(tailResult.events.length, 5);
    assert.equal(tailResult.events[0]?.detail["cmd"], "cmd-16");
    assert.equal(tailResult.events[4]?.detail["cmd"], "cmd-20");
    assert.equal(tailResult.next_seq, 20);
    assert.equal(tailResult.has_more, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── one sequence space (INV-2952) ──

/** An events file as the daemon writes it: each line with its seq, and the epoch beside the file. */
function daemonFile(dir: string, seqs: number[], epoch = "e1", pad = ""): string {
  const path = join(dir, "events.jsonl");
  const at = (seq: number) => new Date(Date.UTC(2026, 11, 12, 3, 0, 0) + seq * 1000).toISOString();
  writeFileSync(path, seqs.map(seq => JSON.stringify({ seq, type: "exec", time: at(seq), source: "agent", detail: { cmd: `cmd-${seq}${pad}` } })).join("\n") + "\n");
  writeFileSync(`${path}.epoch`, `${epoch}\n`);
  return path;
}
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
const seqsOf = (result: { events: { seq: number }[] }) => result.events.map(event => event.seq);

test("the file reader answers in the daemon's sequence space: its seqs and its epoch", async () => {
  const path = daemonFile(tempDir("xwatchdog-space-"), range(101, 105));
  const service = new XWatchdogService({ eventsLogPath: path, daemonUrl: "http://127.0.0.1:49995" });
  const tail = await service.events(0, 3, true);
  assert.deepEqual(seqsOf(tail), [103, 104, 105]);
  assert.equal(tail.next_seq, 105);
  assert.equal(tail.epoch, "e1");
  const after = await service.events(103, 10, false, "e1");
  assert.deepEqual(seqsOf(after), [104, 105], "a cursor from the daemon goes on in the file");
  assert.equal(after.reset, undefined);
});

test("over 2 MB with the daemon down, the tail read and the reads after it share one space", async () => {
  const path = daemonFile(tempDir("xwatchdog-big-"), range(1, 12_000), "e1", "x".repeat(200));
  const service = new XWatchdogService({ eventsLogPath: path, daemonUrl: "http://127.0.0.1:49994" });
  const tail = await service.events(0, 5, true);
  assert.deepEqual(seqsOf(tail), range(11_996, 12_000));
  const next = await service.events(11_998, 500, false, "e1");
  assert.deepEqual(seqsOf(next), [11_999, 12_000], "not a position in the whole file read as one in the last 2 MB");
  assert.equal(next.has_more, false);
});

test("a daemon slow once does not make the next read replay old events after the new ones", async () => {
  const dir = tempDir("xwatchdog-slow-");
  const path = daemonFile(dir, range(101, 105));
  const ring = range(1, 106).map(seq => ({ seq, type: "exec", time: new Date(seq * 1000).toISOString(), detail: { cmd: `cmd-${seq}` } }));
  let calls = 0;
  const daemon = createServer((req, res) => {
    calls += 1;
    if (calls === 1) return; // too slow: the reader falls back to the file
    const since = Number(new URL(req.url ?? "", "http://d").searchParams.get("since") ?? 0);
    const events = ring.filter(event => event.seq > since).slice(0, 500);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ events, next_seq: events.at(-1)?.seq ?? since, has_more: false, epoch: "e1" }));
  });
  await new Promise<void>(resolve => daemon.listen(0, "127.0.0.1", resolve));
  try {
    const service = new XWatchdogService({ eventsLogPath: path, daemonUrl: `http://127.0.0.1:${(daemon.address() as { port: number }).port}` });
    const tail = await service.events(0, 200, true);
    assert.equal(tail.daemon_up, false);
    assert.equal(tail.next_seq, 105);
    const next = await service.events(tail.next_seq, 200, false, tail.epoch);
    assert.equal(next.daemon_up, true);
    assert.deepEqual(seqsOf(next), [106]);
  } finally {
    daemon.closeAllConnections();
    daemon.close();
  }
});

test("a cursor from another epoch is answered with the tail of this one, marked reset", async () => {
  const path = daemonFile(tempDir("xwatchdog-epoch-"), range(1, 4), "e2");
  const service = new XWatchdogService({ eventsLogPath: path, daemonUrl: "http://127.0.0.1:49993" });
  const answer = await service.events(48_211, 200, false, "e1");
  assert.equal(answer.reset, true);
  assert.equal(answer.epoch, "e2");
  assert.deepEqual(seqsOf(answer), [1, 2, 3, 4]);
  assert.equal(answer.next_seq, 4);
  const same = await service.events(2, 200, false, "e2");
  assert.equal(same.reset, undefined);
  assert.deepEqual(seqsOf(same), [3, 4]);
});

test("a file from before the sequence was kept is read from its latest run", async () => {
  const dir = tempDir("xwatchdog-legacy-");
  const path = join(dir, "events.jsonl");
  const line = (seq: number, cmd: string) => JSON.stringify({ seq, type: "exec", time: "2026-12-12T03:00:00Z", detail: { cmd } });
  writeFileSync(path, [line(1, "old-1"), line(2, "old-2"), line(1, "new-1"), line(2, "new-2"), line(3, "new-3")].join("\n") + "\n");
  const service = new XWatchdogService({ eventsLogPath: path, daemonUrl: "http://127.0.0.1:49992" });
  const all = await service.events(0, 50);
  assert.deepEqual(all.events.map(event => event.detail["cmd"]), ["new-1", "new-2", "new-3"]);
  assert.equal(all.epoch, "file-events");
});

test("what a teaching session ran is read back to its start, past the last 500 events", async () => {
  const path = daemonFile(tempDir("xwatchdog-teach-"), range(1, 1_400));
  const service = new XWatchdogService({ eventsLogPath: path, daemonUrl: "http://127.0.0.1:49991" });
  const from = new Date(Date.UTC(2026, 11, 12, 3, 0, 0) + 200 * 1000).toISOString();
  const read = await service.eventsFrom(from);
  assert.deepEqual(read.map(event => event.seq), range(200, 1_400), "every event from the session's start, in order, once");
});
