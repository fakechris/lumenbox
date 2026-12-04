/**
 * The tools for this computer (本机) as an agent is offered them (INV-2394), and the one they replace.
 *
 * Offered only to an agent with a folder connected and the switch on: an agent with none is sent
 * not a byte more than before (prompt-baseline.json). The folders are named in `local_files`, so the
 * agent knows what it may reach without a call; everything else about a call — refusals, what was
 * skipped, what the person was asked — comes back in the call's result.
 *
 * `RunOnHost` is the old door, offered only where the operator's `hostExec` is on and the agent has
 * no folder here: then nothing changed for it. An agent with a folder gets `local_run` instead, and a
 * call by the old name is answered as `local_run` (local-tools.ts).
 */

import type Anthropic from "@anthropic-ai/sdk";
import { DOCKER_WORK } from "./box-paths.ts";
import { WHY_FIELD } from "./consent-case.ts";
import type { LocalGrant } from "./local-access.ts";
import { LOCAL_COPY, LOCAL_FILES, LOCAL_RUN } from "./local-tool-names.ts";

/** What `buildTools` is told about the person's own machine: the old door, and this agent's folders on this computer. */
export type HostOffer = boolean | { legacy: boolean; folders: readonly Pick<LocalGrant, "path" | "mode">[] };

const SECRETS_FIELD = {
  secrets: {
    type: "array",
    items: { type: "string" },
    description:
      "Vault secret ids to place in the command's environment for this run, " +
      "e.g. [\"GITHUB_TOKEN\"]. Each must be granted to you; an ungranted one " +
      "is left out and named back to you.",
  },
} as const;

/** The old door (INV-1344), word for word as it was offered. */
const RUN_ON_HOST_TOOL: Anthropic.Tool = {
  name: "RunOnHost",
  description:
    "Run a command on the person's own computer — the machine LumenBox runs on, " +
    "outside your box. This is how you reach things the box cannot: a device on a " +
    "USB port, AppleScript that drives desktop apps, or a command-line tool " +
    "installed on the host such as `pi`, `claude`, `codex`, `git` against a local " +
    "checkout, or `arduino-cli`. It runs under a directory the operator chose, " +
    "through their shell, so their PATH and aliases apply. " +
    "Every call stops for the person to approve the exact command before it runs, " +
    "so write the command you mean and say in your message why you need it. " +
    "Returns stdout, stderr and the exit code, the same as `bash`.\n\n" +
    "If the command needs a credential — a token to push to git, an API key — name " +
    "the vault secrets it needs in `secrets`, and they are placed in the command's " +
    "environment for that one run. They live on the host, never enter your box, and " +
    "are yours to use only if a person has granted them to you. You never see the " +
    "values; you refer to them by the environment variable name the operator chose.",
  input_schema: {
    type: "object",
    properties: {
      command: { type: "string", description: "The command to run on the host." }, ...WHY_FIELD, // INV-1651
      secrets: {
        type: "array",
        items: { type: "string" },
        description:
          "Vault secret ids to place in the command's environment for this run, " +
          "e.g. [\"GITHUB_TOKEN\"]. Each must be granted to you; an ungranted one " +
          "is left out and named back to you.",
      },
    },
    required: ["command"],
  },
};

function localTools(folders: readonly Pick<LocalGrant, "path" | "mode">[]): Anthropic.Tool[] {
  const listed = folders.map(folder => `\n- ${folder.path} (${folder.mode === "rw" ? "can change" : "read-only"})`).join("");
  return [
    {
      name: LOCAL_FILES,
      description:
        "Read the folders the person connected for you on this computer (本机), their own Mac outside your sandbox:" + listed + "\n" +
        "list: a folder's entries. read: a text file, by lines like read_file. Anything else is refused; only the person can " +
        "connect another folder — ask: a card asks them to choose one (say why). .env files, keys and certificates are skipped. " +
        "To work on a file in your sandbox, copy it in with local_copy.",
      input_schema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "read", "ask"] },
          path: { type: "string", description: "Absolute path inside a connected folder; for ask, where the folder may be." },
          start_line: { type: "number" },
          end_line: { type: "number" },
          why: { type: "string", description: "For ask: what you need the folder for, shown to the person." },
        },
        required: ["action"],
      },
    },
    {
      name: LOCAL_COPY,
      description:
        "Copy a file or folder between this computer and your sandbox. in: from `local` (in a connected folder) to `sandbox` " +
        `(default ${DOCKER_WORK}/inbox/<name>). out: from \`sandbox\` to \`local\`, which must be in a folder you can change, or the ` +
        "person is asked; replacing a file always asks. Up to 10 MB a file, 200 files, 50 MB in all.",
      input_schema: {
        type: "object",
        properties: {
          direction: { type: "string", enum: ["in", "out"] },
          local: { type: "string", description: "Absolute path on this computer." },
          sandbox: { type: "string", description: "Absolute path in your sandbox." },
        },
        required: ["direction", "local"],
      },
    },
    {
      name: LOCAL_RUN,
      description:
        "Run a command on this computer in a connected folder, through the person's shell. It runs under the OS sandbox: it reads " +
        "your connected folders and the system, writes only in folders you can change, and reaches only the sites the person " +
        "allowed. The person approves each command unless they always allowed it, so write the command you mean and say why; " +
        "a refused command is not retried another way. Returns stdout, stderr and the exit code.",
      input_schema: {
        type: "object",
        properties: {
          command: { type: "string" },
          in: { type: "string", description: "The folder to run in: a connected folder or one inside it. Default: the first you can change." },
          ...WHY_FIELD,
          ...SECRETS_FIELD,
        },
        required: ["command"],
      },
    },
  ];
}

/** Adds the old door or this computer's tools to a tool list, by what is offered. */
export function withHostTools(tools: Anthropic.Tool[], offer: HostOffer): void {
  const folders = typeof offer === "object" ? offer.folders : [];
  if (folders.length > 0) tools.push(...localTools(folders));
  else if (offer === true || (typeof offer === "object" && offer.legacy)) tools.push(RUN_ON_HOST_TOOL);
}
