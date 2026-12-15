/**
 * A command on the person's own machine, as the agent reads its result (moved from tools.ts,
 * INV-2394): the old `RunOnHost` door through the operator's `HostRunner`, and the one rendering
 * both it and `local_run` give a run — the output, what the sandbox refused, which secrets it had —
 * so the two cannot drift apart.
 */

import { type HostSecrets, resolveHostSecrets } from "./host-secrets.ts";
import type { ToolContext, ToolOutcome } from "./tools.ts";

/** What a run produced, whichever runner ran it. */
export interface HostRun {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  truncatedBytes: number;
  /** The sandbox's refusal block, when it may be why the command failed. */
  sandboxNote?: string;
}

/**
 * The vault secrets a command asked for, resolved against this agent's grants and audited there; a
 * refused one is left out and named back. A git one reaches git through a one-run helper, not the
 * environment (INV-1408). The box's bundles grant a secret (INV-420/INV-539), never an agent's own
 * scope. A granted secret taints the turn (INV-1309).
 */
export function hostSecretsFor(context: ToolContext, asked: unknown, command: string, box: { id: string; name: string } | undefined): HostSecrets {
  const secrets = resolveHostSecrets(context.vault, Array.isArray(asked) ? (asked as unknown[]) : [], command, {
    agentId: context.agent.id, agentName: context.agent.profile.name,
    ...(context.caller?.userId !== undefined ? { principalId: context.caller.userId } : {}),
    scopeGrants: secretId => context.bundles?.grantsSecret(box, secretId) === true,
  });
  if (secrets.inEnvironment.length + secrets.toGit.length > 0) context.policy?.taint.mark(context.turnId ?? "", "vault");
  return secrets;
}

/** The result as the agent reads it, and — when the command held a credential — the record without its output. */
export function hostRunOutcome(command: string, result: HostRun, secrets: HostSecrets, erased: readonly string[], where = "on the host"): ToolOutcome {
  const refusedSecrets = secrets.refused;
  const granted = [...secrets.inEnvironment, ...secrets.toGit];
  const ended = result.timedOut ? "The command hit the host time limit and was killed." : "";
  const exit = `exit code: ${result.code === null ? "unknown" : result.code}`;
  const parts = [
    result.stdout.trim() !== "" ? result.stdout : "(no stdout)",
    result.stderr.trim() !== "" ? `stderr:\n${result.stderr}` : "",
    result.sandboxNote ?? "",
    ended,
    result.truncatedBytes > 0 ? `(${result.truncatedBytes} bytes of output dropped for length.)` : "",
    refusedSecrets.length > 0 ? `Not run with these secrets — you have not been granted them: ${refusedSecrets.join(", ")}.` : "",
    secrets.inEnvironment.length > 0
      ? "The secrets were in the command's environment only. Never quote a value back, even " +
        "partly; confirm a secret by its effect (a 200, a login, a non-empty check), not by printing it."
      : "",
    secrets.toGit.length > 0 ? `${secrets.toGit.join(", ")} went to git through a credential helper for this run, not into the environment.` : "",
    erased.length > 0 ? `git reported the credential refused by ${erased.join(", ")}: the token is wrong or lacks access there.` : "",
    exit,
  ].filter(part => part !== "");
  return {
    text: parts.join("\n\n"),
    processStatus: result.timedOut ? "timeout" : result.code ?? "unknown",
    isError: result.code !== 0 && !result.timedOut,
    // A command that was handed a credential may have printed it. The record keeps
    // everything that makes the call auditable — what ran, which secrets by name,
    // how it ended — and not the one part that might be the secret itself.
    ...(granted.length > 0
      ? {
          recordAs: [
            `$ ${command}`,
            `ran ${where} with ${granted.join(", ")} available to it (git ones through a helper, the rest in its environment).`,
            "Output withheld from this record: a command given a credential may " +
              "print it, and this is the one place that is known rather than guessed. " +
              "The agent saw it; the transcript does not keep it.",
            refusedSecrets.length > 0 ? `Not granted: ${refusedSecrets.join(", ")}.` : "",
            ended,
            exit,
          ].filter(part => part !== "").join("\n\n"),
        }
      : {}),
  };
}

/**
 * The old door (INV-1344): the operator's `HostRunner`, under the directory they typed. The gate
 * required approval, so a person read the command. The runner is still checked: "enabled" can
 * change under a prompt built a moment earlier.
 */
export async function runOnHostTool(context: ToolContext, input: Record<string, unknown>, unavailable: string, call: string | undefined, box: { id: string; name: string } | undefined): Promise<ToolOutcome> {
  if (context.hostRunner === undefined || !context.hostRunner.enabled) return { text: unavailable, unavailable: "RunOnHost", isError: true };
  const command = String(input.command ?? "").trim();
  if (command === "") return { text: "`command` is required.", isError: true };
  const secrets = hostSecretsFor(context, input.secrets, command, box);
  let erased: string[] = [];
  try {
    const result = await context.hostRunner
      .run(command, secrets.env, call, context.work ? { workId: context.work.id, signal: context.signal } : undefined)
      .finally(() => { erased = secrets.finish().erased; });
    return hostRunOutcome(command, { ...result, ...(result.sandbox?.note !== undefined ? { sandboxNote: result.sandbox.note } : {}) }, secrets, erased);
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
}
