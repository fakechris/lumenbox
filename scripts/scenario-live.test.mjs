/**
 * The live scenario harness and the installation's own box (INV-1828).
 *
 * `npm run scenario` lets a real model run shell commands and write files in a box, and a connect
 * applies a CPU ceiling to it. For a while that box was the one a person was working in: only the
 * home was swapped, and the container name fell through to the default. What would be wrong is
 * exactly that — a live run reaching the default container — so that is what this holds, without
 * Docker or a model: the orchestrator is a stand-in that records which box it was handed.
 */
import { issuedHere } from "../src/agents/principal-root.ts";
import { validateExecution } from "../src/agents/execution-ref.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVAL_PREFIX, evalBoxName, openEvalBox } from "./lib/eval-box.mjs";
import { liveEpisode } from "./scenario-live.mjs";
import { DEFAULT_CONTAINER } from "../src/box/docker.ts";

const KEYS = ["AGENTBOX_HOME", "AGENTBOX_CONTAINER", "AGENTBOX_TOKEN", "AGENTBOX_BOXD_URL"];

/** Runs `body` with these variables and a scratch home, and puts the environment back. */
async function withEnv(vars, body) {
  const before = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  const home = mkdtempSync(join(tmpdir(), "lumenbox-scenario-live-test-"));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, { AGENTBOX_HOME: home }, vars);
  try {
    return await body();
  } finally {
    for (const key of KEYS) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
    rmSync(home, { recursive: true, force: true });
  }
}

/** Stands where the orchestrator does and records the boxes live episodes were given. */
function recordingOrchestrator(connected = true) {
  const calls = [];
  const boxes = [];
  class Orchestrator {
    bus = { idle: async () => {} };
    constructor(options) {
      boxes.push(options.boxProvisioner?.boxName ?? DEFAULT_CONTAINER);
    }
    async connectBox() { calls.push("connect"); return { connected, detail: "box unavailable" }; }
    async prompt(_agent, _text, caller, options) {
      assert.equal(caller.userId, "scenario");
      assert.equal(options?.execution?.source, "person");
      assert.ok(issuedHere(options.execution));
      assert.ok(validateExecution({ principalId: caller.userId, execution: options.execution }));
      calls.push("prompt");
    }
  }
  return { Orchestrator, boxes, calls };
}

const scenario = { name: "t", say: "hello", expect: {} };

test("a live scenario never runs in the installation's own box", async () => {
  // No eval box open: the name would fall through to the default. Refused before an orchestrator exists.
  for (const vars of [{}, { AGENTBOX_CONTAINER: DEFAULT_CONTAINER }, { AGENTBOX_CONTAINER: "" }]) {
    const stand = recordingOrchestrator();
    await withEnv(vars, () => assert.rejects(liveEpisode(scenario, {}, stand), /installation's own box/, JSON.stringify(vars)));
    assert.deepEqual(stand.boxes, [], "nothing was started");
  }

  // With the eval box open, the orchestrator is handed that box by name — and an attached-box
  // URL in the environment does not take its place.
  const name = evalBoxName("scenario-t1");
  const stand = recordingOrchestrator();
  await withEnv({ AGENTBOX_CONTAINER: name, AGENTBOX_TOKEN: "t", AGENTBOX_BOXD_URL: "http://127.0.0.1:1" }, () => liveEpisode(scenario, {}, stand));
  assert.deepEqual(stand.boxes, [name]);
  assert.deepEqual(stand.calls, ["connect", "prompt"]);
  assert.ok(name.startsWith(EVAL_PREFIX));
});

test("the scenarios' box cannot be pointed at the installation's own, by a flag or by the environment", async () => {
  await withEnv({}, () => assert.rejects(openEvalBox({ argv: ["--box", "use", DEFAULT_CONTAINER], isolated: true }), /installation's own box/));
  await withEnv({ AGENTBOX_CONTAINER: DEFAULT_CONTAINER }, () => assert.rejects(openEvalBox({ argv: [], isolated: true }), /installation's own box/));
});

test("a disconnected eval sandbox fails before a live model can run without its tools", async () => {
  const stand = recordingOrchestrator(false);
  await withEnv({ AGENTBOX_CONTAINER: evalBoxName("offline"), AGENTBOX_TOKEN: "t" },
    () => assert.rejects(liveEpisode(scenario, {}, stand), /could not connect.*box unavailable/));
  assert.deepEqual(stand.calls, ["connect"]);
});

test("a live episode includes the parent wake after each background fork, even across an idle gap", async () => {
  const stand = recordingOrchestrator();
  let listener, drains = 0;
  const open = [{ kind: "reminder" }, { kind: "fork", background: true }];
  class Orchestrator extends stand.Orchestrator {
    constructor(options) {
      super(options);
      this.pendingWork = {
        open: () => open,
        onSettled(fn) { listener = fn; return () => { listener = undefined; }; },
      };
      this.bus.idle = async () => {
        drains++;
        if (drains === 1) {
          // Child turn ended. Its report will be queued after this idle observation.
          setImmediate(() => listener?.(open.pop()));
        } else if (drains === 2) {
          // The parent forks again. This one settles during the drain.
          listener({ kind: "fork", background: true });
        } else if (drains === 3) {
          options.onTurnEvent({ type: "tool_start", agentName: "Front", tool: "DeliverFile" });
        }
      };
    }
  }
  const result = await withEnv({ AGENTBOX_CONTAINER: evalBoxName("fork-return"), AGENTBOX_TOKEN: "t" },
    () => liveEpisode(scenario, {}, { Orchestrator }));
  assert.deepEqual(result.trail, ["Front:DeliverFile"]);
  assert.equal(drains, 3);
  assert.equal(listener, undefined);
});

test("a live episode follows scheduled continuations through to delivery (INV-3026)", async () => {
  const stand = recordingOrchestrator();
  let drains = 0;
  class Orchestrator extends stand.Orchestrator {
    constructor(options) {
      super(options);
      let queued = true, wakes = 0;
      this.bus.idle = async () => {
        assert.ok(queued, "the wake must have arrived before another drain");
        queued = false;
        if (++drains === 3) options.onTurnEvent({ type: "tool_start", agentName: "Front", tool: "DeliverFile" });
      };
      this.goalLoop = {
        scheduledWake() {
          if (wakes++ === 2) return;
          return new Promise(resolve => setImmediate(() => { queued = true; resolve(); }));
        },
      };
    }
  }
  const result = await withEnv({ AGENTBOX_CONTAINER: evalBoxName("continuation"), AGENTBOX_TOKEN: "t" },
    () => liveEpisode(scenario, {}, { Orchestrator }));
  assert.deepEqual(result.trail, ["Front:DeliverFile"]);
  assert.equal(drains, 3);
});
