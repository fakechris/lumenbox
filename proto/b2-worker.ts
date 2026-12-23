// PROTOTYPE (INV-3508). The B2 store on its own thread: the host's event loop posts an operation and gets what to publish back.
import { parentPort, workerData } from "node:worker_threads";
import { ControlStore } from "./b2-store.ts";
const store = new ControlStore(workerData.path, workerData.synchronous);
const clock = () => performance.timeOrigin + performance.now();
parentPort!.on("message", ({ id, op, args, sent }: { id: number; op: string; args: unknown[]; sent: number }) => {
  const began = clock();
  try {
    const value = op === "txnMs" ? store.txnMs : (store as unknown as Record<string, (...a: unknown[]) => unknown>)[op]!(...args);
    parentPort!.postMessage({ id, value, waited: began - sent, ran: clock() - began });
  } catch (error) { parentPort!.postMessage({ id, error: (error as Error).message, waited: began - sent, ran: clock() - began }); }
});
