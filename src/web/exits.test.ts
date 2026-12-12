/**
 * Every way the host process ends, or nearly ends (INV-2852): a stop signal, a terminal closed, a server stopped by what
 * embeds it — each leaves the clean-stop record; a rejection nobody awaited is logged and survived; an error nobody caught
 * still ends the process, and is not written down as a stop on purpose.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STOP_SIGNALS, watchExits } from "./clean-exit.ts";
import { HOME_LOCK_FILE, holdHome, processStart } from "../host/home-lock.ts";
import { TurnLedger, turnLedgerPath } from "../host/resume.ts";
import { childHost } from "../testing/child-host.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const lockOf = (home: string) => JSON.parse(readFileSync(join(home, HOME_LOCK_FILE), "utf8")) as { pid: number; boot?: string; stopped?: { how: string } };

function host(t: { after(fn: () => void | Promise<void>): void }, what: string, home: string) {
  const child = childHost(t, fileURLToPath(new URL("./testing/exit-host.ts", import.meta.url)), [what, home]);
  let out = "", err = "";
  child.stdout!.on("data", chunk => { out += String(chunk); });
  child.stderr!.on("data", chunk => { err += String(chunk); });
  const ready = new Promise<void>(resolve => child.stdout!.on("data", () => { if (out.includes("ready")) resolve(); }));
  const ended = new Promise<{ code: number | null; out: string; err: string }>(resolve => child.on("close", code => resolve({ code, out, err })));
  return { child, ready, ended };
}

{
  test("each stop signal writes the clean-stop record under the open turns and on the home, once", () => {
    for (const signal of STOP_SIGNALS) {
      const proc = new EventEmitter();
      const marked: string[] = [], stops: string[] = [];
      const unwatch = watchExits({ noteCleanShutdown: () => { marked.push(signal); return 1; } }, () => {}, { stopped: how => { stops.push(how); } }, proc as never);
      proc.emit(signal);
      proc.emit(signal);
      assert.deepEqual(marked, [signal], `${signal}: the open turns are marked once`);
      assert.deepEqual(stops, [signal], `${signal}: and the home says how this run left`);
      unwatch();
      assert.deepEqual(proc.eventNames(), [], "stopping the server takes every listener off");
    }
  });

  test("a terminal closing on the host is a stop on purpose: the process ends and the next run reads that it stopped", { timeout: 20_000 }, async t => {
    const home = tempDir("agentbox-exits-hup-");
    const running = host(t, "wait", home);
    await running.ready;
    running.child.kill("SIGHUP");
    const ended = await running.ended;
    assert.equal(ended.code, 0);
    assert.equal(lockOf(home).stopped?.how, "SIGHUP");
    assert.equal(holdHome(home).last, "stopped");
  });

  test("a rejection nobody was waiting for is logged and the host keeps running", { timeout: 20_000 }, async t => {
    const home = tempDir("agentbox-exits-reject-");
    const ended = await host(t, "reject", home).ended;
    assert.equal(ended.code, 0, ended.err);
    assert.match(ended.out, /still running/);
    assert.match(ended.err, /a background call failed and nothing was waiting for it; the host goes on\. Error: the wake failed/);
  });

  test("an error nobody caught ends the process, is logged, and is not recorded as a stop on purpose", { timeout: 20_000 }, async t => {
    const home = tempDir("agentbox-exits-throw-");
    const ended = await host(t, "throw", home).ended;
    assert.notEqual(ended.code, 0);
    assert.match(ended.err, /stopping on an error nothing caught; the next start recovers\. Error: half way through a write/);
    assert.equal(lockOf(home).stopped, undefined);
    assert.equal(holdHome(home).last, "died", "the next run reads that the last one died");
  });

  test("a second server on a home a live host holds does not start: it is told who holds the home and what to do", async () => {
    const home = tempDir("agentbox-exits-second-");
    const previous = process.env.AGENTBOX_HOME;
    process.env.AGENTBOX_HOME = home;
    try {
      // The holder: another live process, named with the time the system says it started.
      writeFileSync(join(home, HOME_LOCK_FILE), `${JSON.stringify({ pid: process.ppid, at: new Date().toISOString(), started: processStart(process.ppid) })}\n`);
      const { startWebServer } = await import("./server.ts");
      await assert.rejects(startWebServer({ port: 0, host: "127.0.0.1", token: "t0k", useBox: false, onLog: () => {} }),
        new RegExp(`Another LumenBox process \\(pid ${process.ppid}\\) is running on .*\\. Stop it first, or use the app that is already open; nothing was changed by this one\\.`));
      assert.equal(lockOf(home).pid, process.ppid, "and the home is still the first one's");
    } finally {
      if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    }
  });

  test("a server stopped by what embeds it leaves the clean-stop record, and its run is named on the home", async () => {
    const home = tempDir("agentbox-exits-embedded-");
    const previous = process.env.AGENTBOX_HOME;
    process.env.AGENTBOX_HOME = home;
    try {
      const { startWebServer } = await import("./server.ts");
      // Every repeating timer set from here on, less the ones cleared: what a stopped server would leave firing.
      const running = new Map<unknown, string>(), setReal = globalThis.setInterval, clearReal = globalThis.clearInterval;
      globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => { const timer = setReal(...args); running.set(timer, new Error().stack?.split("\n")[2]?.trim() ?? ""); return timer; }) as typeof setInterval;
      globalThis.clearInterval = ((timer: Parameters<typeof clearInterval>[0]) => { running.delete(timer); clearReal(timer); }) as typeof clearInterval;
      const before = process.listenerCount("SIGTERM");
      let readyListeners = before;
      const stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "t0k", useBox: false, onLog: () => {},
        onReady: () => { readyListeners = process.listenerCount("SIGTERM"); } });
      assert.equal(lockOf(home).pid, process.pid);
      assert.equal(typeof lockOf(home).boot, "string", "the run that holds the home is the one its turn ledger stamps");
      const ledger = new TurnLedger(turnLedgerPath());
      ledger.begin({ id: "long-turn", agentId: "ada", about: "a long piece of work" });
      stop();
      assert.equal(ledger.interrupted().find(turn => turn.id === "long-turn")?.cleanExit, true);
      assert.equal(lockOf(home).stopped?.how, "stopped by its embedder");
      // Its sweeps stop with it: an old server's timers beside a new one's send an owed reply or a digest twice.
      globalThis.setInterval = setReal; globalThis.clearInterval = clearReal;
      assert.deepEqual([...running.values()].filter(where => where.includes("/src/web/server.ts")), [], "a stopped server leaves none of its own timers running");
      for (const timer of running.keys()) clearReal(timer as never);
      assert.equal(readyListeners, before + 1, "the clean-stop listener is already installed when the host announces readiness");
    } finally {
      if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    }
  });
}
