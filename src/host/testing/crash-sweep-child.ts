import { fixtureAdmission } from "../../testing/admission.ts";
/**
 * The dying host of the crash sweep: `--child <cut> <root>` runs the one turn over `root` and
 * kills itself at the cut (see crash-sweep-kit.ts). Only the sweep's tests start it.
 */
import { inHandFor, recoverThenOpen, type Recovered } from "../start-recovery.ts";
import { StartGate } from "../start-gate.ts";
import { CHAT, host, REQUEST } from "./crash-sweep-kit.ts";

const childArg = process.argv.indexOf("--child");
if (childArg < 0) throw new Error("usage: crash-sweep-child.ts --child <cut> <root>");
const point = process.argv[childArg + 1]!;
const root = process.argv[childArg + 2]!;
process.env.AGENTBOX_HOME = root;
const replay = process.argv.includes("--replay");
const dying = host(root, point, replay || point === "admitted");
if (replay) {
  const gate = new StartGate<Recovered>();
  dying.orch.bus.holdUntil = gate.opened;
  const connected = await dying.orch.connectBox();
  if (!connected.connected) throw new Error(connected.detail);
  const recovered = await recoverThenOpen({
    host: dying.orch, gate, inHand: inHandFor(dying.orch, () => dying.deliveries.pending()),
    rescue: () => [], log: () => {},
  });
  if (recovered.messages !== 1) process.exit(65);
  await dying.orch.settle(10_000);
  process.exit(0);
}
const ada = dying.registry.create({ name: "Ada", boxId: dying.registry.defaultBox().id });
const connected = await dying.orch.connectBox();
if (!connected.connected) throw new Error(connected.detail);
const card = dying.tasks.create({ title: "Run the three steps", requester: "p-chris", assigneeId: ada.id, sourceMessageId: REQUEST })!;
dying.tasks.update(card.id, { status: "doing" }, "channel");
dying.deliveries.open({ id: "d1", recoveryVersion: 1, kind: "request", messageId: REQUEST, chatKey: CHAT, conversation: "main", agentId: ada.id, before: 0, taskId: card.id, at: new Date().toISOString() });
dying.orch.bus.sendFromUser(ada.id, "run the three steps", fixtureAdmission({ messageId: REQUEST }));
if (point === "admitted") process.kill(process.pid, "SIGKILL");
await dying.orch.bus.wake(ada.id);
await dying.orch.settle(10_000);
// Reaching here means the turn ended without passing the cut: the parent reads the exit code.
process.exit(0);
