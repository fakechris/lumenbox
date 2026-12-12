import type { ServerResponse } from "node:http";
import type { StartGate } from "../host/start-gate.ts";

export class WebhookStartup {
  private readonly waiting = new Set<(opened: boolean) => void>();
  private failed = false;

  constructor(private readonly gate: Pick<StartGate<unknown>, "isOpen" | "opened">) {
    void gate.opened.then(() => this.finish(true), () => this.finish(false));
  }

  private finish(opened: boolean): void {
    this.failed = !opened;
    for (const settle of this.waiting) settle(opened);
  }

  wait(res: ServerResponse): Promise<boolean> {
    if (res.destroyed || this.failed) return Promise.resolve(false);
    if (this.gate.isOpen()) return Promise.resolve(true);
    if (this.waiting.size >= 32) return Promise.resolve(false);
    return new Promise(resolve => {
      const closed = () => settle(false);
      const timer = setTimeout(closed, 25_000);
      const settle = (opened: boolean) => {
        clearTimeout(timer);
        res.off("close", closed);
        this.waiting.delete(settle);
        resolve(opened);
      };
      this.waiting.add(settle);
      res.once("close", closed);
    });
  }
}
