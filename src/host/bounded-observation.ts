/** Bound the wait even for a read-only observer that ignores cancellation. */
export async function boundedObservation<T>(controller: AbortController, ttl: number, observe: (signal: AbortSignal) => Promise<T>) {
  const { signal } = controller;
  if (signal.aborted) return;
  const abort = new Promise<undefined>(resolve => signal.addEventListener("abort", () => resolve(undefined), {once:true}));
  const timer = setTimeout(() => controller.abort(), ttl);
  try { return await Promise.race([abort, observe(signal)]); }
  finally { clearTimeout(timer); }
}
