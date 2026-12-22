/**
 * The `Delegate` tool's definition, built for the engines a box carries (INV-2359).
 *
 * Built from `presetsIn(engines)` rather than every preset: a commercial image carries pi alone,
 * and a model offered `claude` there would delegate to an engine that is not in the box. Where the
 * box's image says nothing about its engines (`engines` undefined), every preset is offered, which
 * is the definition every agent had before this existed, byte for byte.
 *
 * An engine the image installs on request (INV-3086: Claude Code and MCode on the default image) is
 * offered and said to be not there yet, and its session form is promised only once it is installed.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { workerFields } from "./child-scope.ts";
import { ASYNC_CONTRACT } from "./async-contract.ts";
import { onRequestIn, presetsIn, type OfferedEngines } from "./presets.ts";

export function delegateTool(engines?: OfferedEngines): Anthropic.Tool {
  const presets = presetsIn(engines);
  const onRequest = onRequestIn(engines);
  const sessions = presets.filter(preset => preset.acp !== undefined && !onRequest.includes(preset.name)).map(preset => preset.name);
  const laterSessions = presets.filter(preset => preset.acp !== undefined && onRequest.includes(preset.name)).map(preset => preset.name);
  return {
    name: "Delegate",
    description:
      "Hand a self-contained piece of work to a specialist engine installed in your " +
      "box — deep work on a repository, where reading dozens of files and iterating " +
      "against tests is the job itself. Available engines: " +
      presets.map(preset => `${preset.name} (${preset.summary}${onRequest.includes(preset.name) ? " Not in this box until installed: ask the person, then use `install`." : ""})`).join(" ") +
      "\n\nIt runs as a background job and you get a job id back. " + ASYNC_CONTRACT +
      " `Jobs` shows how far it is and what it did. Say what done looks like — the engine cannot " +
      "ask you a question, so an ambiguous brief comes back as confident work on the " +
      "wrong thing. It works in the directory you name and can change files there. " +
      "What it spends is billed to whoever asked you, like everything else you do. When a " +
      "[host] note says this turn has read a lot and the work left is deep work in one " +
      "repository, this is where it goes." +
      // Said only where an engine in this box has the session form: pi alone has none.
      (sessions.length === 0 ? "" :
        "\n\nWith mode \"session\" (engines that support it: " +
        sessions.join(", ") +
        ") the engine stays up between briefs: you get a session id, you are told when a brief " +
        "finishes, and meanwhile you can `steer` it with a correction, `cancel` the brief, give it " +
        "the next brief with `session_id` + `prompt`, or `close` it. Its permission questions go " +
        "to the person through the usual approval.") +
      (laterSessions.length === 0 ? "" :
        `\n\n${laterSessions.join(", ")} can run with mode "session" only once installed; until then it has no session here.`),
    input_schema: {
      type: "object",
      properties: {
        ...workerFields(),
        preset: {
          type: "string",
          enum: presets.map(preset => preset.name),
          description: "Which engine.",
        },
        prompt: {
          type: "string",
          description:
            "The whole brief, self-contained: what to do, where, and what finished " +
            "looks like. It is the only thing the engine will be told.",
        },
        cwd: {
          type: "string",
          description: "Directory to work in — usually a repository checkout.",
        },
        tools: {
          type: "array",
          items: { type: "string" },
          description:
            "MCP tools the engine may call through this host, by name (`server__tool`) or a " +
            "whole server (`server__*`) — only ones you can call yourself. Name what the brief " +
            "needs and nothing more: the engine sees exactly this list. Omit for none.",
        },
        session: {
          type: "boolean",
          description:
            "Resume the engine's own thread from the last delegation in this conversation " +
            "with the same directory and model (default true where the engine supports it). " +
            "False starts a fresh thread.",
        },
        install: {
          type: "boolean",
          description:
            "When the engine is not in the box: install it now, at the pinned version, on " +
            "the work volume (it survives a rebuild). Takes a few minutes and runs as a job; " +
            "ask the person first, then call again with the brief once the job has finished.",
        },
        mode: {
          type: "string",
          enum: presets.some(p => p.name === "pi") ? ["job", "session", "proposal"] : ["job", "session"],
          description: "job: run once (default). session: steerable. Read with Jobs." + (presets.some(p => p.name === "pi") ? " proposal: managed pi, brief only, no tools or project context." : ""),
        },
        session_id: {
          type: "string",
          description: "An open session of yours to act on: with `prompt` the next brief; with `steer` a correction into the running brief; with `cancel` or `close`.",
        },
        steer: { type: "string", description: "Text for the engine to take into the brief it is working on now. Delivered is not adopted; check its output." },
        cancel: { type: "boolean", description: "Stop the brief in flight; the session stays open." },
        close: { type: "boolean", description: "End the session; a brief in flight is stopped." },
      },
      required: ["preset"],
    },
  };
}

/** The turn's tool list with `Delegate` described for this box's engines; untouched where they are unknown. */
export function delegateIn(tools: Anthropic.Tool[], engines: OfferedEngines | undefined): Anthropic.Tool[] {
  return engines === undefined ? tools : tools.map(tool => (tool.name === "Delegate" ? delegateTool(engines) : tool));
}
