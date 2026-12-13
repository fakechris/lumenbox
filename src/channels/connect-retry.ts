/** Retry a single request, never a whole message which may already have sent earlier chunks. */
export async function connectRetry<T>(send: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await send(); }
    catch (error) {
      const cause = error instanceof Error && error.cause ? error.cause : error;
      const code = (cause as NodeJS.ErrnoException | undefined)?.code;
      // A read timeout or lost acknowledgement may follow a successful write.
      if (attempt >= 2 || !code || !["ECONNREFUSED", "EAI_AGAIN", "ENOTFOUND", "UND_ERR_CONNECT_TIMEOUT"].includes(code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
}
