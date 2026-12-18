/** One queue for computer and browser operations per desktop. Revocations never enter it. */
export class DesktopOperations {
  /** Normalize only the two scoped aliases. Older daemons reject those paths.
   * Both forms use the same display hold, headless policy and dispatch queue. */
  classify(method: string | undefined, url: string) {
    const scopedDesktop = method === "POST" && (url === "/browser/scoped" || url === "/computer/scoped");
    const route = (method ?? "GET") + " " + (scopedDesktop ? url.slice(0, -"/scoped".length) : url);
    const resourceRoute = ["POST /computer", "POST /browser", "POST /exec", "POST /exec/scoped",
      "POST /clipboard/read", "POST /clipboard/write", "POST /record/start", "POST /record/stop", "POST /displays/ensure", "POST /displays/control", "POST /displays/pin"].includes(route);
    return { route, scopedDesktop, resourceRoute };
  }

  private readonly tails = new Map<number, Promise<void>>();

  async run<T>(display: number, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(display) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>(resolve => { release = resolve; });
    this.tails.set(display, tail);
    await previous;
    try {
      // Authorization belongs inside operation: it must run AFTER the wait.
      return await operation();
    } finally {
      release();
      if (this.tails.get(display) === tail) this.tails.delete(display);
    }
  }
}
