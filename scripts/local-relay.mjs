#!/usr/bin/env node
/**
 * A phone relay in a process of its own, on loopback, for the end-to-end protocol acceptance
 * (src/web/client-api/acceptance.test.ts, INV-2217): the server connects out to it and the
 * reference client reaches the server through it, as a phone reaches a Mac through the real one.
 * Prints `relay <ws url>` once listening, then serves until stopped. Run under
 * `--experimental-transform-types` (the relay is the TypeScript in src/mobile-relay/).
 */
const { startRelayServer } = await import(new URL("../src/mobile-relay/relay-server.ts", import.meta.url).href);
const relay = await startRelayServer(0, "127.0.0.1");
process.stdout.write(`relay ${relay.url}\n`);
const stop = () => { void relay.close().finally(() => process.exit(0)); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
