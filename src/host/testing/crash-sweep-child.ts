import { fixtureAdmission } from "../../testing/admission.ts";
/**
 * The dying host of the crash sweep: `--child <cut> <root>` runs the one turn over `root` and
 * kills itself at the cut (see crash-sweep-kit.ts). Only the sweep's tests start it.
 */
import { CHAT, host, REQUEST } from "./crash-sweep-kit.ts";

const childArg = process.argv.indexOf("--child");
if (childArg < 0) throw new Error("usage: crash-sweep-child.ts --child <cut> <root>");
const point = process.argv[childArg + 1]!;
const root = process.argv[childArg + 2]!;
process.env.AGENTBOX_HOME = root;
const dying = host(root, point);
const ada = dying.registry.create({ name: "Ada", boxId: dying.registry.defaultBox().id });
const connected = await dying.orch.connectBox();
if (!connected.connected) throw new Error(connected.detail);
const card = dying.tasks.create({ title: "Run the three steps", requester: "p-chris", assigneeId: ada.id, sourceMessageId: REQUEST })!;
dying.tasks.update(card.id, { status: "doing" }, "channel");
dying.deliveries.open({ id: "d1", recoveryVersion: 1, kind: "request", messageId: REQUEST, chatKey: CHAT, conversation: "main", agentId: ada.id, before: 0, taskId: card.id, at: new Date().toISOString() });
dying.orch.bus.sendFromUser(ada.id, "run the three steps", fixtureAdmission({ messageId: REQUEST }));
await dying.orch.bus.wake(ada.id);
await dying.orch.settle(10_000);
// Reaching here means the turn ended without passing the cut: the parent reads the exit code.
process.exit(0);
