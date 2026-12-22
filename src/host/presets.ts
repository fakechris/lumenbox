/**
 * Presets: somebody else's engine, installed as one capability.
 *
 * The turn engine here is a coordinator — channels, organisation, evidence, and
 * middleweight work. It is deliberately not a deep coding harness, because that is ten
 * engineer-years somebody else has already spent, and winning that race would not be
 * worth having. So the answer for "read this repository and make the tests pass" is to
 * hand it to an engine built for exactly that, and stay the thing that decides, meters
 * and records.
 *
 * A preset is that engine as a unit with five faces, and each is a decision:
 *
 *   - **Packaging.** The engine and its dependencies are a versioned part of the box.
 *     Pinned, never `latest`: an engine that silently upgrades under a running
 *     installation changes what every delegated task does, and the first anyone hears
 *     of it is different results. Upgrading is an explicit act.
 *   - **Interface.** Upward, exactly one tool. Mirroring an engine's own thirty tools
 *     into our list would hand it the orchestration, and the orchestration is the part
 *     we keep: our agent is the one that decides, the preset is the one that works.
 *   - **Skills.** The box's skills directory is projected where the engine looks for
 *     it, so a method written once is available to whoever executes it.
 *   - **Metering.** `relayEnv` points the engine's model traffic at a relay, so the
 *     provider's key stays outside the box. Two paths, and the operator's wins:
 *     with `AGENTBOX_RELAY_URL` and `AGENTBOX_RELAY_TOKEN` both set, `delegateEnv`
 *     hands the engine that external relay as-is (nothing here meters it). With them
 *     unset, Delegate asks the host's own relay (model-relay.ts) to mint a route for
 *     this one job — a bearer good only for that route, leased while it is used — and
 *     the real key is attached on the host side when the bytes are forwarded
 *     (tools.ts, the `modelRelay.mint` branch). That relay reads the provider's
 *     stream as it passes only to count tokens, and records each call as a `delegate`
 *     row in usage.jsonl with the agent, work and job on it. An attached box cannot
 *     reach the host, so it gets no route and is told so. Setting exactly one of the
 *     two variables is the misconfiguration absences.ts reports at startup.
 *   - **Acceptance.** A preset carries the golden tasks that prove it still works, so
 *     an upgrade or a provider change is re-checked rather than assumed.
 *
 * This file owns the first four as data and the fifth as a name. Nothing here spawns
 * anything: the running is `bash background: true` and `Jobs`, which is what makes a
 * delegated engine visible, interruptible and loggable exactly like any other job.
 */

import { posix } from "node:path";
import { BOX_IMAGE_REPO } from "../box/docker.ts";
import type { HealthResult } from "../protocol/index.ts";
import type { BoxPaths } from "./box-paths.ts";

/**
 * The flag that makes each engine write its machine-readable stream, from which the host reads
 * the engine's own completion report (INV-908, engine-report.ts).
 */
/** The provider entry opencode's relay config declares; a bare model id is named under it. */
export const OPENCODE_RELAY_PROVIDER = "lumenbox";

export const MACHINE_OUTPUT: Readonly<Record<"claude" | "pi" | "opencode" | "mcode", string>> = {
  claude: "--output-format stream-json --verbose",
  pi: "--mode json",
  opencode: "--format json",
  mcode: "--output-format stream-json",
};

/**
 * A command with the on-demand engines on its PATH, ahead of nothing the image ships. They
 * live on the work volume (`paths.engines`), so they survive a box rebuild, under a prefix of
 * their own so nothing else in the box depends on them. The image's own layer (when a version
 * was named at build) is found first on PATH; this is the fallback the person chose at use
 * time. Every path a preset names comes from `boxPaths` (box-paths.ts), which knows the box's kind.
 * This is the Docker form; where only the pinned install may run, delegateCommand and probeCommand
 * use its absolute path instead (INV-1720).
 */
export function withEnginesPath(command: string, paths: BoxPaths): string {
  return `export PATH="$PATH:${paths.enginesBin}"; ${command}`;
}

/** The line that projects the box's skills where this engine looks, or undefined when it looks nowhere we may write. */
export function skillsLink(preset: Preset, paths: BoxPaths): string | undefined {
  const mount = preset.skillsMount?.(paths);
  if (mount === undefined) return undefined;
  return `mkdir -p ${paths.shell(posix.dirname(mount))} && ln -sfn ${paths.skills} ${paths.shell(mount)}`;
}

export function piProposal(prompt: string, model: string): string {
  // stdin keeps @paths and flags in the brief literal. Do not load project code or link skills.
  return `printf '%s' ${quoteForShell(prompt)} | pi -p --no-session --no-tools --no-extensions --no-context-files --no-skills --no-prompt-templates --no-themes ${MACHINE_OUTPUT.pi} --model ${quoteForShell("lumenbox/" + model)}`;
}

/**
 * A delegated run as the box starts it: the engines on PATH and, where the engine homes are
 * per agent (a host box), the skills linked into this agent's home first.
 */
export function delegateCommand(preset: Preset, paths: BoxPaths, command: string): string {
  // Native confinement sets the agent's base environment after the caller's. Stay inside
  // that state directory, but use a private config and a temporary database per invocation.
  if (paths.routeRoot) {
    const root = quoteForShell(paths.routeRoot);
    const setup = preset.name === "pi" ? `export PI_CODING_AGENT_DIR=${root}` :
      `export XDG_CONFIG_HOME=${root}; db=$(mktemp -d ${root}/data.XXXXXXXX) || exit 1; export XDG_DATA_HOME="$db"; trap 'rm -rf -- "$db"' EXIT`;
    command = `( ${setup}; ${command} )`;
  }
  const link = paths.skillsAtRun ? skillsLink(preset, paths) : undefined;
  const body = link !== undefined ? `${link} && ${command}` : command;
  const at = paths.pinnedEngine?.(preset.program);
  if (at === undefined) return withEnginesPath(body, paths);
  // Where only the pinned install may run (a host box, INV-1720): the install's bin goes first,
  // and the engine's name is a function calling it by absolute path, so neither the person's
  // PATH nor a function from their shell profile can put another engine in its place. If the
  // pinned one went away since the probe, the run stops and says so; it never falls back.
  return (
    `export PATH="${paths.enginesBin}:$PATH"; ` +
    `[ -x ${at} ] || { echo "the pinned ${preset.name} ${preset.install.version} is not installed at ${at}; an engine of the person's own is not run in its place" >&2; exit 127; }; ` +
    `${preset.program}() { ${at} "$@"; }; ${body}`
  );
}

/**
 * How Delegate checks the engine is there before it starts anything; exit 0 means it is. On a
 * Docker box anywhere on PATH: the image's layer, or the install on the work volume. Where only
 * the pinned install may run (a host box), that file and at the preset's version, which the
 * install's own package.json says without the engine being started. What it found otherwise is
 * printed, for engineMissing to say.
 */
export function probeCommand(preset: Preset, paths: BoxPaths): string {
  const at = paths.pinnedEngine?.(preset.program);
  if (at === undefined) return withEnginesPath(`command -v ${preset.program}`, paths);
  const { package: pkg, version } = preset.install;
  const manifest = `${paths.engines}/lib/node_modules/${pkg}/package.json`;
  return (
    `[ -x ${at} ] || { echo "nothing at ${at}"; exit 1; }; ` +
    `v=$(sed -n 's/^ *"version": *"\\([^"]*\\)".*/\\1/p' ${manifest} 2>/dev/null | head -n 1); ` +
    `[ "$v" = "${version}" ] || { echo "${at} is \${v:-of no version ${manifest} names}, not ${version}"; exit 1; }; echo ${at}`
  );
}

/** What Delegate says when the probe found no engine it may run; `found` is what the probe printed. */
export function engineMissing(preset: Preset, paths: BoxPaths, found: string): string {
  const { package: pkg, version } = preset.install;
  const ask =
    `Ask the person whether to install it (${pkg} ${version}, a few minutes, kept on the work ` +
    `volume) and if they say yes call Delegate again with \`install: true\`.`;
  if (paths.pinnedEngine === undefined) {
    // The default image carries opencode and pi only (INV-3086): a brief, or an earlier task, that
    // names another engine gets this sentence, and nothing else is started in its place.
    return (
      `The ${preset.name} engine is not in this box: its image does not carry it and it has not been installed here. ` +
      `${ask} No other engine is run in its place. Or an operator bakes it into the image with a version named at build.`
    );
  }
  return (
    `The pinned ${preset.name} ${version} is not installed in this box (${found.trim() || "the probe found nothing"}). ` +
    `A ${preset.name} the person installed themselves on this machine is not used: Delegate runs only the pinned one, ` +
    `at ${paths.pinnedEngine(preset.program)}. ${ask}`
  );
}

export interface Preset {
  /** What an agent names in the Delegate tool. */
  name: string;
  /**
   * How to put it in the box when the person wants it and the image does not carry it.
   * Pinned, like the image layer: the version is the preset's, not npm's latest, so two
   * boxes that chose the same engine run the same engine. Installed under `paths.engines`.
   */
  install: {
    package: string;
    version: string;
    ignoreScripts?: boolean;
  };
  /** One line, in the tool description, so a model can pick between presets. */
  summary: string;
  /** The engine's executable, as its install names it under `bin` (probeCommand checks it is there). */
  program: string;
  /**
   * The command, given the prompt already shell-quoted and, when the relay names one,
   * the model in this engine's own format (opencode says `provider/model`, others say
   * other things — the operator sets the variable to match the engine they operate).
   *
   * Non-interactive by construction: a delegated engine that stops to ask a question
   * would hang a job nobody is watching. v1 is deliberately one-shot; a session
   * protocol (ACP) is the upgrade, and it changes this line and nothing else. What that
   * upgrade is, measured on mcode's ACP, is docs/81 (INV-1234): a session per delegation,
   * permission questions to the policy gate, steer and cancel as the engine's own calls.
   */
  run: (quotedPrompt: string, model?: string, extraArgs?: string, paths?: BoxPaths, builtInRelay?: boolean) => string;
  /**
   * Where this engine looks for reusable methods, if it does, on this box. The box's own
   * skills directory is linked here (`skillsLink`): at install on a Docker box, before each
   * run where the engine homes are per agent.
   */
  skillsMount?: (paths: BoxPaths) => string | undefined;
  /** Environment that points the engine's model traffic at our relay, and names the model where the engine reads one. */
  relayEnv: (baseUrl: string, token: string, model: string | undefined, paths: BoxPaths) => Record<string, string>;
  /**
   * The session form (docs/81): the command that runs the engine's ACP surface on its stdio,
   * for boxd to keep alive and the host to speak to. Absent for engines without one; the
   * one-shot `run` stays the whole story for them.
   */
  acp?: { command: (model?: string, paths?: BoxPaths) => string };
  /**
   * The wires this engine can speak to a model over. The built-in relay forwards bytes as
   * sent, so an engine that only speaks Anthropic's API cannot be pointed at an OpenAI-wire
   * provider through it; the Delegate tool checks this and says so instead of starting a run
   * that fails on its first call.
   */
  wires: readonly ("anthropic" | "openai")[];
  /**
   * How the engine delivers its report (INV-1261): `mcp` through the face's `delegate_submit`
   * (checked while the run is on, resubmitted until accepted), `file` by writing
   * `reportPath(jobId)` before it exits (checked when the run settles).
   */
  report: "mcp" | "file";
  /**
   * A config file some engines need before a relay URL means anything to them (pi's
   * models.json, opencode's provider catalog). Written into the box before the job starts,
   * with the token as an environment reference, never inline.
   */
  relayConfig?: (
    url: string,
    tokenVar: string,
    wire: "anthropic" | "openai",
    model: string,
    paths: BoxPaths
  ) => { file: string; content: string; env: Record<string, string> };
  /**
   * The command-line fragment that routes the engine's permission prompts to the host's face
   * (Claude Code's `--permission-prompt-tool`), when the engine has one. With it the run does
   * not skip permissions; without a face the run falls back to skipping them, said out loud.
   */
  permissionArgs?: string;
  /** The fragment that opens or resumes the engine's own thread under a capsule id. */
  session?: (id: string, resumed: boolean) => string;
  /**
   * The sixth face (docs/33): the file, environment and command-line fragment that make this
   * engine talk to one remote MCP server — ours, on the host — and no other of ours. The token
   * travels in the environment under `tokenVar`, never in the file and never on the command
   * line; the file is written to `file` before the job starts.
   */
  mcpFace: (url: string, tokenVar: string, file: string) => {
    content: string;
    env: Record<string, string>;
    args: string;
    /** What the review found and the operator should know. */
    note?: string;
  };
}

/**
 * The presets this box knows how to drive.
 *
 * opencode first, because it is the one whose non-interactive run is a documented
 * single command today and whose session protocol is native for the v2. Others follow
 * the same shape or they are not presets.
 */
const PRESETS_MUTABLE: Preset[] = [
  // Filled below; the pi preset is appended after the definitions it refers to.
];
export const PRESETS: readonly Preset[] = PRESETS_MUTABLE;
PRESETS_MUTABLE.push(...([
  {
    name: "opencode",
    report: "mcp",
    summary: "A coding agent: reads a repository, edits files, runs tests, iterates.",
    program: "opencode",
    install: {
      package: "opencode-ai",
      version: "1.18.25",
    },
    // --auto, because a headless `opencode run` auto-rejects every tool permission
    // without it — the engine "works" and does nothing. The box is the sandbox; the
    // permission prompt has no one to ask. The model travels as a flag because this
    // engine has no model environment variable (measured on 1.18.25).
    // The model is `provider/model` to opencode. A bare id is the relay's model and is named
    // under the relay's own provider entry (relayConfig below); a qualified id — an operator's
    // AGENTBOX_RELAY_MODEL naming a catalogue provider — passes through as written.
    run: (quoted, model, extraArgs, _paths, builtInRelay) => {
      // Internal ids can contain a slash. Only an external relay can name a catalogue provider.
      const id = builtInRelay || !model?.includes("/") ? `${OPENCODE_RELAY_PROVIDER}/${model}` : model;
      return `opencode run --auto ${MACHINE_OUTPUT.opencode}${model ? ` -m ${builtInRelay ? quoteForShell(id) : id}` : ""}${extraArgs ? ` ${extraArgs}` : ""} ${quoted}`;
    },
    skillsMount: paths => `${paths.homes.opencode}/skill`,
    wires: ["anthropic", "openai"],
    // Measured on 1.18.25: opencode ignores ANTHROPIC_BASE_URL/OPENAI_BASE_URL — its endpoints
    // come from a provider catalogue, overridable only in its config file. Until INV-1359's
    // matrix (2026-10-26) the relay token travelled as MINIMAX_API_KEY, which lit the
    // catalogue's minimax-cn provider and sent the token to the vendor itself: every opencode
    // delegation on a relayed MiniMax installation died before its first model call. Now the
    // environment carries only the route, and the config file (relayConfig) names it as a
    // provider — no vendor variable is set, so no catalogue provider lights up by accident.
    relayEnv: (baseUrl, token) => ({
      LUMENBOX_RELAY_URL: baseUrl,
      LUMENBOX_RELAY_TOKEN: token,
    }),
    // opencode's job-local config, merged under the per-job OPENCODE_CONFIG face file (the image
    // ships none, so nothing of the operator's is overwritten). The route and token are `{env:}`
    // references — opencode substitutes them anywhere in the text — so the file's content is the
    // same for every job of one model. Separate config roots isolate different models and wires.
    // The SDK package follows the wire: both are bundled with opencode.
    relayConfig: (_url, tokenVar, wire, model, paths) => ({
      file: `${paths.homes.opencode}/opencode.json`,
      content: `${JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          provider: {
            [OPENCODE_RELAY_PROVIDER]: {
              npm: wire === "openai" ? "@ai-sdk/openai-compatible" : "@ai-sdk/anthropic",
              name: "lumenbox relay",
              options: { baseURL: "{env:LUMENBOX_RELAY_URL}/v1", apiKey: `{env:${tokenVar}}` },
              models: model !== undefined ? { [model]: { name: model } } : {},
            },
          },
        },
        null,
        2
      )}\n`,
      env: {},
    }),
    // opencode reads a config file named by OPENCODE_CONFIG and expands `{env:VAR}` in it; it
    // still merges its global config, so an operator's own MCP entries in the box would load
    // beside ours (our image ships none). `oauth: false` keeps it from trying a browser flow
    // against a route that answers 401 to anything but its bearer.
    mcpFace: (url, tokenVar, file) => ({
      content: `${JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          mcp: {
            lumenbox: {
              type: "remote",
              url,
              headers: { Authorization: `Bearer {env:${tokenVar}}` },
              oauth: false,
            },
          },
        },
        null,
        2
      )}\n`,
      env: { OPENCODE_CONFIG: file },
      args: "",
      note: "opencode merges its global config too; only ours ships in the image",
    }),
  },
  {
    name: "claude",
    report: "mcp",
    summary: "Claude Code: the same shape, for repositories it already knows well.",
    program: "claude",
    install: {
      package: "@anthropic-ai/claude-code",
      version: "2.1.250",
    },
    // The same headless truth as opencode's --auto, in this engine's dialect; inside
    // the box the sandbox is the container, not the prompt. Untested until a claude
    // build ships in an image — says so in docs/25.
    run: (quoted, model, extraArgs) =>
      `claude -p ${MACHINE_OUTPUT.claude}${extraArgs?.includes("--permission-prompt-tool") ? "" : " --dangerously-skip-permissions"}` +
      `${model ? ` --model ${model}` : ""}${extraArgs ? ` ${extraArgs}` : ""} ${quoted}`,
    permissionArgs: "--permission-prompt-tool mcp__lumenbox__permission",
    session: (id, resumed) => (resumed ? `--resume ${id}` : `--session-id ${id}`),
    skillsMount: paths => `${paths.homes.claude}/skills`,
    wires: ["anthropic"],
    // Claude Code's runtime is its environment: where the model is, which key, which model,
    // where its own state lives. All of it is set per run, none of it persists in the box.
    relayEnv: (baseUrl, token, model, paths) => ({
      ANTHROPIC_BASE_URL: baseUrl,
      // The bearer form: what a compatible endpoint (MiniMax's /anthropic, and the relay
      // in front of it) expects, and what Chris runs Claude Code with by hand.
      ANTHROPIC_AUTH_TOKEN: token,
      ...(model !== undefined ? { ANTHROPIC_MODEL: model } : {}),
      CLAUDE_CONFIG_DIR: paths.homes.claude,
      DISABLE_AUTOUPDATER: "1",
      DISABLE_TELEMETRY: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    }),
    // Claude Code expands `${VAR}` in MCP config, and `--strict-mcp-config` restricts it to the
    // servers given by `--mcp-config` — so the file must be *passed*, not merely present in the
    // working directory (the review's finding; the CLI reference agrees).
    mcpFace: (url, tokenVar, file) => ({
      content: `${JSON.stringify(
        {
          mcpServers: {
            lumenbox: { type: "http", url, headers: { Authorization: `Bearer \${${tokenVar}}` } },
          },
        },
        null,
        2
      )}\n`,
      env: {},
      args: `--mcp-config ${quoteForShell(file)} --strict-mcp-config`,
    }),
  },
] as Preset[]));

PRESETS_MUTABLE.push({
  name: "pi",
  report: "file",
  summary: "pi: a small coding agent with sessions and skills; good for scoped edits and scripts.",
  program: "pi",
  install: {
    package: "@earendil-works/pi-coding-agent",
    version: "0.85.1",
    ignoreScripts: true,
  },
  // -p prints and exits; --no-session keeps a one-shot run out of pi's session store;
  // --approve trusts the project's own skills and extensions, since the box is the sandbox.
  // The provider is the relay's entry in models.json (relayConfig), so the model is named
  // as `lumenbox/<id>`. Measured on 0.85.1 (README and docs/models.md).
  run: (quoted, model, extraArgs) =>
    `pi -p --no-session --approve ${MACHINE_OUTPUT.pi}${model ? ` --model ${quoteForShell(`lumenbox/${model}`)}` : ""}${extraArgs ? ` ${extraArgs}` : ""} ${quoted}`,
  skillsMount: paths => `${paths.homes.pi}/skills`,
  wires: ["anthropic", "openai"],
  // pi reads no BASE_URL variables; its providers come from models.json (below). The token
  // still travels in the environment, which the file references as `$VAR`.
  relayEnv: (_baseUrl, token) => ({ LUMENBOX_RELAY_TOKEN: token }),
  relayConfig: (url, _tokenVar, wire, model, paths) => ({
    file: `${paths.homes.pi}/models.json`,
    content: `${JSON.stringify(
      {
        providers: {
          lumenbox: {
            baseUrl: url,
            api: wire === "openai" ? "openai-completions" : "anthropic-messages",
            apiKey: "$LUMENBOX_RELAY_TOKEN",
            models: [{ id: model }],
          },
        },
      },
      null,
      2
    )}\n`,
    env: {},
  }),
  // pi has no MCP client (its README says so, and why). The face file is still written, as
  // a note the engine can read, so a lent tool is at least named where the run looks.
  mcpFace: (url, tokenVar) => ({
    content: `${JSON.stringify(
      { note: "pi cannot call MCP servers; these host tools were offered but are unreachable from pi", url, token: `$${tokenVar}` },
      null,
      2
    )}\n`,
    env: {},
    args: "",
    note: "pi has no MCP client; lend it tools as CLI scripts in the box instead",
  }),
});

/** How many model steps one mcode delegation may take before the engine stops it (exit 7, reported as `limit_exceeded`). */
export const MCODE_MAX_STEPS = 200;

/**
 * The profile an mcode run is given: written by the run itself, from its environment, into a
 * directory that exists only for that run.
 *
 * mcode reads its provider from `config.yaml` in its data directory and expands no variables
 * there, so the relay token would have to sit in that file in plain text. The way out is to
 * give each run a data directory of its own (`MINIMAX_DATA_DIR` to a `mktemp -d`), write the
 * file there from `$LUMENBOX_RELAY_TOKEN` at the last moment, and remove the directory when
 * the run ends however it ends (`trap … EXIT`): nothing with the token outlives the job, and
 * the route it names is revoked at job end anyway. The file also carries the engine's goal
 * verification, which for a custom provider defaults to `none` — the worker's own word that it
 * finished — and must be `subagent` here (INV-1232, verification-policy.ts). Read from
 * minimax-code 9a93560 / 0.6.12; the permission policy is on the command line below.
 */
function mcodeProfileShell(model: string | undefined, permissionMode?: "default", paths?: BoxPaths): string {
  const id = model !== undefined ? quoteForShell(model) : '"${LUMENBOX_RELAY_MODEL:?mcode needs a model name}"';
  // The session form names its permission policy in the profile (there is no flag for `acp`):
  // `default` is Ask, which is what routes the question to this host. Never the engine's own
  // default, `auto`, which classifies in MiniMax's cloud (docs/81 §1).
  const mode = permissionMode !== undefined ? `permissionMode: ${permissionMode}\\n` : "";
  // Its skills (INV-1719): mcode also reads `<data dir>/skills` (its "user-global" root, which
  // may be a symlink; read from 0.6.12). Where `~` is not the box's (a host box), the box's skills
  // are linked there, in the run's own directory, and leave with it; elsewhere `~/.agents/skills`
  // is linked at install and this line is not written.
  const skills = paths !== undefined && paths.home === undefined ? ` && ln -s ${paths.skills} "$d/skills"` : "";
  return (
    // TERM is trapped as well as EXIT: boxd ends a session with a TERM to the process group, and
    // bash runs no EXIT trap for a signal it was not told about — the profile would outlive the
    // engine. With TERM named, bash waits for the engine to go, then removes the directory.
    `d=$(mktemp -d /tmp/mcode.XXXXXX) && trap 'rm -rf "$d"' EXIT && trap 'rm -rf "$d"; exit 143' TERM INT HUP && umask 077 && m=${id} && ` +
    `printf 'custom_provider:\\n  lumenbox:\\n    api: %s\\n    options:\\n      apiKey: %s\\n      baseURL: %s\\n    models:\\n      %s: {}\\ndefaultModel: custom_provider:lumenbox/%s\\n${mode}goal:\\n  verification: subagent\\n' ` +
    `"\${LUMENBOX_RELAY_API:-anthropic-messages}" "\${LUMENBOX_RELAY_TOKEN:?mcode needs the relay token}" "\${LUMENBOX_RELAY_URL:?mcode needs the relay url}" "$m" "$m" > "$d/config.yaml" && ` +
    `export MINIMAX_DATA_DIR="$d"${skills}`
  );
}

PRESETS_MUTABLE.push({
  name: "mcode",
  report: "file",
  summary: "MiniMax Code: MiniMax's own coding agent, tuned for the M3 family; explore / worker / verifier sub-agents, strict about finishing.",
  program: "mcode",
  // Not --ignore-scripts: the engine needs better-sqlite3's native binding, which its install
  // fetches as a prebuilt. Needs Node 22.19+ in the box (0.6.x refuses older, exit 1).
  install: {
    package: "@minimax-ai/code",
    version: "0.6.12",
  },
  // `exec` is the one-shot surface: no prompts, no login for a custom provider, and an
  // interaction it would have needed fails the run instead of hanging it. `--permission full`
  // is not optional: the default, `smart`, sends every tool input the local rules cannot decide
  // to MiniMax's cloud gateway (permission/src/cloud-gateway.ts), key or no key. The box is the
  // sandbox; the prompt has no one to ask. `--max-steps` is the budget; the engine reports
  // `limit_exceeded` when it is reached. The model is the relay's entry, named as
  // `custom_provider:lumenbox/<id>`, and travels as a flag as well as in the profile.
  run: (quoted, model, extraArgs, paths) =>
    `${mcodeProfileShell(model, undefined, paths)} && mcode exec --config "$d/config.yaml" ${MACHINE_OUTPUT.mcode} --permission full --max-steps ${MCODE_MAX_STEPS}` +
    ` --model "custom_provider:lumenbox/$m"${extraArgs ? ` ${extraArgs}` : ""} ${quoted}`,
  // The session form: the same profile, Ask as the permission policy, and the engine's ACP
  // surface on its stdio for boxd to hold (docs/81). The model goes in the profile's
  // defaultModel; `mcode acp` has no --model flag.
  acp: { command: (model, paths) => `${mcodeProfileShell(model, "default", paths)} && mcode acp` },
  // mcode reads `~/.agents/skills` and no variable moves it, so where `~` is not the box's there is no
  // mount: the run links the skills into its own data directory instead (mcodeProfileShell).
  skillsMount: paths => (paths.home !== undefined ? `${paths.homes.mcode}/skills` : undefined),
  wires: ["anthropic", "openai"],
  // mcode reads no BASE_URL or API_KEY variables at all (bash-subprocess-env.ts scrubs them from
  // what it runs). The relay travels under our own names and becomes the profile at run time;
  // telemetry is off by both names it honours. Nothing here is a file in the box.
  relayEnv: (baseUrl, token, model) => ({
    LUMENBOX_RELAY_URL: baseUrl,
    LUMENBOX_RELAY_TOKEN: token,
    ...(model !== undefined ? { LUMENBOX_RELAY_MODEL: model } : {}),
    MCODE_DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
  }),
  // The wire is decided on the host; the run writes it into the profile. The file written here
  // is a note only (the real profile is per run, see mcodeProfileShell) and names no secret.
  relayConfig: (url, tokenVar, wire, _model, paths) => ({
    file: `${paths.homes.mcode}/mcode-relay.json`,
    content: `${JSON.stringify(
      { note: "mcode's profile is written per run from the environment into a temporary MINIMAX_DATA_DIR; this file only records the route", url, token: `$${tokenVar}`, api: wire === "openai" ? "openai-completions" : "anthropic-messages" },
      null,
      2
    )}\n`,
    env: { LUMENBOX_RELAY_API: wire === "openai" ? "openai-completions" : "anthropic-messages" },
  }),
  // mcode has an MCP client, but its servers are configured in the same profile file; lending
  // tools through it is the ACP step (INV-1234), not this one-shot preset.
  mcpFace: (url, tokenVar) => ({
    content: `${JSON.stringify(
      { note: "this one-shot mcode preset does not load MCP servers; the host tools below were offered but are not reachable from it", url, token: `$${tokenVar}` },
      null,
      2
    )}\n`,
    env: {},
    args: "",
    note: "mcode is run one-shot without MCP servers here; lend it tools as CLI scripts in the box instead",
  }),
});

/** The one-line install for a preset, as `bash -lc` runs it in the box; the skills link too where it is made once. */
export function installCommand(preset: Preset, paths: BoxPaths): string {
  const { package: pkg, version, ignoreScripts } = preset.install;
  const after = paths.skillsAtRun ? undefined : skillsLink(preset, paths);
  return (
    `mkdir -p ${paths.engines} && npm install -g --prefix ${paths.engines}${ignoreScripts ? " --ignore-scripts" : ""} ` +
    `${quoteForShell(`${pkg}@${version}`)}` +
    (after !== undefined ? ` && ${after}` : "") +
    ` && echo "installed ${preset.name} ${version} under ${paths.engines}"`
  );
}

export function presetNamed(name: string): Preset | undefined {
  return PRESETS.find(preset => preset.name === name);
}

/**
 * The engines a box's image says it carries (INV-2359): `/etc/lumenbox/contract.json`, which boxd
 * hands back in `/health` as `contract`. An engine with a version is carried; an empty one is not
 * (a commercial image carries pi alone: Claude Code may not be redistributed).
 *
 * The file parser only. Undefined means the file named nothing to narrow by — it was absent, or
 * every version was empty (install on demand). What an absent file offers is `enginesOffered`.
 */
export function enginesCarried(contract: HealthResult["contract"]): readonly string[] | undefined {
  const carried = PRESETS.filter(preset => (contract?.engines?.[preset.name] ?? "") !== "").map(preset => preset.name);
  return carried.length > 0 ? carried : undefined;
}

/**
 * The engines a box offers to Delegate, carried first, with the ones it does not carry but installs
 * on request named in `onRequest` (INV-3086). Still a list of names, so everything that only asks
 * "may this engine be named here" reads it as before; the Delegate definition reads `onRequest` to
 * say which are not there yet, and never promises a session from an engine that is not installed.
 */
export type OfferedEngines = readonly string[] & { readonly onRequest?: readonly string[] };

/**
 * The engines the image says may be installed on request (`onRequest` in its contract): only known
 * presets, and never one it also carries — the carried version wins. Empty for an image that names
 * none, which is every image before INV-3086 and the commercial pi-only image.
 */
export function enginesOnRequest(contract: HealthResult["contract"]): readonly string[] {
  const listed = contract?.onRequest;
  const named: readonly string[] = Array.isArray(listed) ? listed : [];
  return PRESETS.filter(preset => named.includes(preset.name) && (contract?.engines?.[preset.name] ?? "") === "").map(preset => preset.name);
}

/** Which of a box's offered engines are installed on request rather than carried; none where that is not said. */
export function onRequestIn(engines: OfferedEngines | undefined): readonly string[] {
  return engines?.onRequest ?? [];
}

const OFFICIAL_IMAGE = `${BOX_IMAGE_REPO}:`;
const UNSTATED_ENGINES = "这台沙盒没有说明它带着哪些引擎";

/**
 * Which Delegate presets a connected box may be offered (INV-2834).
 *
 * The file wins when it is present, including a file whose versions are all empty: that is
 * install-on-demand, and every preset is offered. Provenance applies only when the file is
 * absent. An official image we placed, or the person's own machine, still offers every preset.
 * Anything else offers none, and says so once. An empty list is not a refused connection.
 *
 * An image that names engines `onRequest` (INV-3086) offers those too, after what it carries and
 * marked as such (`OfferedEngines`): Delegate's own probe then finds them installed or offers the
 * install, so what is discovered is what is actually in the box.
 */
export function enginesOffered(
  health: { contract?: HealthResult["contract"]; headless?: boolean },
  placed: { kind?: string; image?: string }
): OfferedEngines | undefined {
  if (health.contract !== undefined) {
    const carried = enginesCarried(health.contract);
    const onRequest = enginesOnRequest(health.contract);
    // An image carrying nothing (an unpinned local build) stays install-on-demand for every preset.
    if (onRequest.length === 0 || carried === undefined) return carried;
    return Object.assign([...carried, ...onRequest], { onRequest });
  }
  if (placed.kind === "host" || health.headless === true) return undefined;
  if (typeof placed.image === "string" && (placed.image.startsWith(OFFICIAL_IMAGE) || placed.image.startsWith(`${BOX_IMAGE_REPO}@sha256:`))) return undefined;
  console.error(`[box] ${UNSTATED_ENGINES}`);
  return [];
}

/** The presets a box offers: the ones its image carries, or all of them when that is unknown. */
export function presetsIn(engines: readonly string[] | undefined): readonly Preset[] {
  return engines === undefined ? PRESETS : PRESETS.filter(preset => engines.includes(preset.name));
}

/** Single-quoted for `bash -lc`, which is how every delegated prompt travels. */
export function quoteForShell(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The environment a delegated run gets: the relay, and nothing else of ours.
 *
 * Empty when no relay is configured, and that is the honest default — without one the
 * engine has no credential, says so, and the alternative (handing it ours) is the one
 * thing the vault exists to prevent.
 */
/** Where a delegated engine's model traffic goes. Named here so absences.ts and this file cannot drift. */
export const RELAY_URL_VARIABLE = "AGENTBOX_RELAY_URL";
export const RELAY_TOKEN_VARIABLE = "AGENTBOX_RELAY_TOKEN";
/**
 * The model a delegated engine should use, in that engine's own format. Optional: an
 * engine without one falls back to whatever it would pick alone, which for a fresh
 * install is usually a refusal to pick — so a configured relay wants this set too.
 */
export const RELAY_MODEL_VARIABLE = "AGENTBOX_RELAY_MODEL";

export function delegateEnv(preset: Preset, paths: BoxPaths): Record<string, string> {
  const baseUrl = process.env[RELAY_URL_VARIABLE];
  const token = process.env[RELAY_TOKEN_VARIABLE];
  if (baseUrl === undefined || baseUrl === "" || token === undefined || token === "") return {};
  return preset.relayEnv(baseUrl, token, undefined, paths);
}

/** The relay's model choice, or undefined when the operator has not named one. */
export function delegateModel(): string | undefined {
  const model = process.env[RELAY_MODEL_VARIABLE];
  return model === undefined || model === "" ? undefined : model;
}
