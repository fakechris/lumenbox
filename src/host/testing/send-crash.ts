import { sendBoundary } from "./send-boundary.ts";

const [root, cut] = process.argv.slice(2);
if (!root || root !== process.env.AGENTBOX_HOME || (cut !== "before" && cut !== "after")) throw Error("Expected disposable home and send boundary");
const host = sendBoundary(root, cut);
host.open("original");
await host.recovery.sweep();
throw Error("Send boundary was not reached");
