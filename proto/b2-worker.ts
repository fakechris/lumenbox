// PROTOTYPE (INV-3508). The B2 store on its own thread: the host's event loop posts an operation and gets what to publish back.
import { parentPort, workerData } from "node:worker_threads";
import { ControlStore } from "./b2-store.ts";
const store = new ControlStore(workerData.path, workerData.synchronous);
parentPort!.on("message", ({ id, op, args }: { id: number; op: string; args: unknown[] }) => {
  try {
    if (op === "txnMs") return parentPort!.postMessage({ id, value: store.txnMs });
    parentPort!.postMessage({ id, value: (store as unknown as Record<string, (...a: unknown[]) => unknown>)[op]!(...args) });
  } catch (error) { parentPort!.postMessage({ id, error: (error as Error).message }); }
});
