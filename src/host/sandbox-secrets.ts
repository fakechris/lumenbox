/**
 * A secret an agent's sandbox command names (INV-2496): `bash` with `secrets: ["NAME"]`, the shape `RunOnHost` has.
 *
 * The person chose, per secret, whether the agent's sandbox may use it (vault.ts `Grant.sandbox`). Only then is the
 * value resolved — audited with where and the command's first words — and handed to the box for that one command's
 * process environment, or its stdin with `secret_stdin`. The host writes it nowhere else: not the prompt, not the
 * transcript, not the box's saved shell state (shell-service.ts unsets it before the save), not a job's record.
 *
 * What comes back is scrubbed before the agent or the record sees it: every held form the outbound redactor knows (the
 * value, base64, base64url, percent-encoded, spaces removed — redact-outbound.ts) is replaced by `[vault:NAME]`. The
 * transcript and the provider request are scrubbed again by the vault-wide redactor (secret-redaction.ts).
 *
 * A command that names a secret it may not use is not run: a command that expected a key and ran without it may do the
 * wrong thing (write a config with an empty key), and the plain reason is what the agent needs to say to the person.
 */

import { outboundRedactor } from "./redact-outbound.ts";
import type { ToolContext } from "./tools.ts";
import { vaultPrincipal } from "./turn-principal.ts";

export interface SandboxSecrets {
  /** For the box: the values by name, for this one command. */
  env: Record<string, string>;
  /** The names given, in order. */
  names: string[];
  /** The name also written to stdin, when one was. */
  stdin?: string;
  /** Replaces every held form of the values given, for the result. */
  redact(text: string): string;
  /** The same, over a command's two streams. */
  scrub<T extends { stdout: string; stderr: string }>(result: T): T;
}

export interface SandboxConfigurationNeed {
  /** Names the person has not granted to this agent. */
  notGranted: string[];
  /** Names granted on this computer only, not to the agent's sandbox. */
  hostOnly: string[];
}

/** What the agent is told when a named secret may not be used here, or undefined when every one may. */
export type SandboxSecretsOutcome = { ok: SandboxSecrets } | { refused: string; configuration?: SandboxConfigurationNeed };

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export function requestedSecrets(asked: unknown, stdin: unknown) {
  const names = Array.isArray(asked) ? [...new Set(asked.map(item => String(item).trim()).filter(name => name !== ""))] : [];
  const stdinName = typeof stdin === "string" && stdin.trim() !== "" ? stdin.trim() : undefined;
  if (stdinName !== undefined && !names.includes(stdinName)) names.push(stdinName);
  return { names, stdinName };
}

/** Resolves the secrets a sandbox command named, or says plainly why the command will not run. */
export function sandboxSecretsFor(
  context: Pick<ToolContext, "vault" | "agent" | "caller" | "policy" | "turnId" | "boxKind">,
  asked: unknown,
  stdin: unknown,
  command: string,
  background: boolean
): SandboxSecretsOutcome | undefined {
  const { names, stdinName } = requestedSecrets(asked, stdin);
  if (names.length === 0) return undefined;
  const bad = names.find(name => !NAME.test(name));
  if (bad !== undefined) return { refused: `Not run: ${JSON.stringify(bad)} is not a secret's name (letters, digits and _).` };
  if (stdinName !== undefined && background) {
    return { refused: "Not run: `secret_stdin` needs a command you wait for; start it without `background`, or name the secret in `secrets` only." };
  }
  const vault = context.vault;
  if (vault === undefined) {
    return {
      refused: "Not run: there is no vault on this installation, so no secret can be given to a command.",
      configuration: { notGranted: names, hostOnly: [] },
    };
  }
  const caller = {
    agentId: context.agent.id,
    agentName: context.agent.profile.name,
    ...vaultPrincipal(context.caller), // the roster's id, and the sign-in a key may still be saved under (INV-3375)
  };
  const env: Record<string, string> = {};
  const hostOnly: string[] = [];
  const missing: string[] = [];
  for (const name of names) {
    const address = vault.commandId?.(name, caller.principalId, caller.identity) ?? name;
    const value = vault.resolve(address, { ...caller, where: "sandbox", command });
    if (value !== undefined) { env[name] = value; continue; }
    // Granted, but for commands on this computer only: the person's choice, said as such.
    if (vault.covers(address, caller)) hostOnly.push(name);
    else missing.push(name);
  }
  if (hostOnly.length + missing.length > 0) {
    return {
      refused: [
        "Not run.",
        hostOnly.length > 0
          ? `${hostOnly.join(", ")}: the person allowed it for commands on this computer only, not in your sandbox. ` +
            "They can allow your sandbox in Settings → Team → Secrets; ask them in one line, and never ask them to type it into the chat or a terminal."
          : "",
        missing.length > 0 ? `${missing.join(", ")}: not granted to you. Ask for it with AskSecret.` : "",
      ].filter(part => part !== "").join(" "),
      configuration: { notGranted: missing, hostOnly },
    };
  }
  // The sandbox grant covers this process. Its redacted result does not establish that
  // the model read a secret. Preserve any independent restrictions already on the turn.
  if (context.boxKind === "host") context.policy?.taint.mark(context.turnId ?? "", "vault");
  const redact = outboundRedactor(Object.entries(env));
  const scrub = <T extends { stdout: string; stderr: string }>(result: T): T => ({ ...result, stdout: redact(result.stdout), stderr: redact(result.stderr) });
  return { ok: { env, names, ...(stdinName !== undefined ? { stdin: stdinName } : {}), redact, scrub } };
}

/** The line a result carries so the agent knows what it had, never what it was. */
export function sandboxSecretsNote(names: readonly string[], stdin: string | undefined): string {
  const how = stdin !== undefined ? ` (${stdin} also on its stdin)` : "";
  return `${names.join(", ")} ${names.length === 1 ? "was" : "were"} in this command's environment only${how}; ` +
    "any copy in the output is shown as [vault:NAME]. Confirm by effect, never by printing it.";
}
