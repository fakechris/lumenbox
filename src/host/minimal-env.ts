/**
 * The environment a process an agent starts on the person's machine gets (INV-2404).
 *
 * The server's own environment holds what an agent's command has no business seeing: the model
 * providers' keys, `AGENTBOX_UI_TOKEN`, whatever the shell that started the app exported. An
 * approved `env`, a crash dump or a chatty build prints it, and the output goes back to the model
 * and into the transcript. The OS sandbox limits files and network, not the environment, so the
 * environment is built here instead of inherited: what a program needs to run and find its tools,
 * by name, and nothing else. What a caller adds on purpose — the egress proxy, the sandbox's own
 * variables, an agent's state directories, the `secretEnv` a person granted for one call, a
 * server's configured `env` block — goes over this, at the call site, where the reason is written.
 *
 * Every path that starts a process for an agent on the host uses it: `RunOnHost`
 * (host-runner.ts), a stdio MCP server (mcp.ts), the native-environment daemon's commands,
 * jobs and engines (src/boxd/shell-service.ts `agentEnvironment`), and since INV-2408 a lifecycle
 * hook (hooks.ts) and the daemon itself (src/box/headless-boxd.ts). `PATH` there is the login
 * shell's, read once (agent-shell.ts), so no command runs the person's profile. A Docker box's processes keep
 * the container's environment: the container is their wall, and it holds only what docker.ts
 * passed it by name.
 */

/** Variables a program needs to run as it would in the person's terminal: none of them is a credential. */
export const INHERITED_VARIABLES = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "TERM",
  "TMPDIR",
  "TZ",
  // A GUI tool on a Linux host finds the person's desktop by these (Wayland's socket is under the runtime directory) (the sandbox decides whether it may reach it).
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  // On a network behind a proxy nothing connects without these; under the sandbox the egress relay's own
  // replace them. A proxy URL with a password in it is the one credential this can pass: it is the network
  // the person's own terminal uses, and without it a command there reaches nothing.
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  // Where a company's root certificate is, without which TLS through its proxy fails: paths, not secrets.
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
] as const;

/** Prefixes kept whole: the locale categories (`LC_ALL`, `LC_CTYPE`, …). */
const INHERITED_PREFIXES = ["LC_"] as const;

/** The variables of `parent` a process an agent starts may see, and nothing else from it. */
export function minimalEnv(parent: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    if ((INHERITED_VARIABLES as readonly string[]).includes(name) || INHERITED_PREFIXES.some(prefix => name.startsWith(prefix))) env[name] = value;
  }
  return env;
}
