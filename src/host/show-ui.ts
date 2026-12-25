/**
 * ShowUI: the agent composes a card out of A2UI v0.9 components, and the host checks it
 * against the one small catalog lumenbox renders (docs/79).
 *
 * Three decisions live here. The catalog is a named subset of A2UI's basic catalog, so the
 * page, Feishu and the text fallback all know every component by sight; nothing that
 * carries an external URL or has no card equivalent is in it. Validation runs the real
 * `MessageProcessor` from `@a2ui/web_core`, the same code the page renders with, so the
 * host never accepts what the page would refuse. And what is kept per surface is the full
 * message list that rebuilds it — the tool input is shorthand for the model; the messages
 * are what travels and what is stored.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { BASIC_COMPONENTS, BASIC_FUNCTIONS, Catalog, DataModel, MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core/v0_9";
import { LUMENBOX_COMPONENTS } from "./show-ui-components.ts";
import { SHOW_UI_FUNCTIONS } from "./show-ui-functions.ts";
import { agentboxHome, envNumber } from "../config.ts";
import { appendLine, type LedgerKind } from "./jsonl.ts";
import { DOCKER_WORK } from "./box-paths.ts";

import { type A2uiMessage, actionText, normalizeComponent, type SurfaceDraw, SHOW_UI_CATALOG_ID, SHOW_UI_COMPONENTS, SHOW_UI_PROTOCOL, SHOW_UI_ROOT, surfaceDrawOf, unwrapItems, wholeDataMessages } from "./show-ui-catalog.ts";
export { normalizeComponent };

export { type A2uiMessage, actionText, SHOW_UI_CATALOG_ID, SHOW_UI_COMPONENTS, SHOW_UI_PROTOCOL, SHOW_UI_ROOT };

/** More than this is not a card; it is a page, and the page would crawl. */
export const SHOW_UI_MAX_COMPONENTS = 80;

const names = new Set(SHOW_UI_COMPONENTS);
type ShowUiCatalog = Catalog<(typeof BASIC_COMPONENTS)[number] | (typeof LUMENBOX_COMPONENTS)[number]>;
let catalog: ShowUiCatalog | undefined;

/** The lumenbox catalog, built once from the basic catalog's component definitions. */
export function showUiCatalog(): ShowUiCatalog {
  if (catalog === undefined) {
    catalog = new Catalog(
      SHOW_UI_CATALOG_ID,
      SHOW_UI_PROTOCOL,
      [...BASIC_COMPONENTS.filter(api => names.has(api.name)), ...LUMENBOX_COMPONENTS],
      BASIC_FUNCTIONS.filter(fn => SHOW_UI_FUNCTIONS.includes(fn.name))
    );
  }
  return catalog;
}

/** What the tool takes, after the handler's shape checks. */
export interface ShowUiInput {
  surface: string;
  components?: unknown;
  data?: unknown;
  /** Data-model edits by path, without resending components: [{path: "/steps/1/status", value: "done"}]. */
  patch?: unknown;
  title?: string;
  close?: boolean;
  /**
   * Where a FilePreview or Link may point: the agent's box's work directory, `workDir(box)`, the
   * same bound as the Files panel (INV-1736). The tool passes it; none given is the image's.
   */
  workDir?: string;
}

/** A surface as last drawn: enough to redraw it whole in any later process. */
export interface SurfaceRecord {
  work?: import("../agents/work-attention.ts").WorkStamp;
  agentId: string;
  agentName: string;
  conversation: string;
  surfaceId: string;
  /**
   * The drawing this is, new at every call: a chat keeps the cards posted before it on screen, and only the buttons of
   * this one still speak (surface-action.ts). Absent on a card last drawn before drawings had names.
   */
  draw?: string;
  title?: string;
  /** The messages that build the surface from nothing. */
  messages: A2uiMessage[];
  at: string;
}

export type Compiled =
  | { ok: true; /** What to send now. */ send: A2uiMessage[]; /** What rebuilds the surface from nothing; empty after a close. */ full: A2uiMessage[] }
  | { ok: false; reason: string };

/**
 * Turns one ShowUI call into A2UI messages and proves them against the catalog.
 *
 * A first call creates the surface; a later call for the same surface only sends the new
 * components, since every call carries the whole card. Validation replays the full list
 * through a throwaway processor, so an update that would leave the page with a broken
 * surface is refused before anything is sent.
 */
export function compileSurface(input: ShowUiInput, existing: SurfaceRecord | undefined): Compiled {
  const surfaceId = input.surface;
  const work = input.workDir ?? DOCKER_WORK;
  if (input.close === true) {
    if (existing === undefined) return { ok: false, reason: `There is no card "${surfaceId}" to close.` };
    return { ok: true, send: [{ version: "v0.9", deleteSurface: { surfaceId } }], full: [] };
  }
  // A data-only call (INV-1280): the card stays, the numbers move. `data` is the whole model as
  // the agent now means it; `patch` edits paths. Either is proved by replaying the surface with it appended.
  if (input.components === undefined && existing !== undefined && (input.data !== undefined || input.patch !== undefined)) {
    const moved = moveData(surfaceId, input, existing.messages);
    if (!moved.ok) return moved;
    const reason = proveSurface([...existing.messages, ...moved.send]);
    return reason !== undefined ? { ok: false, reason } : moved;
  }
  if (!Array.isArray(input.components) || input.components.length === 0) {
    return { ok: false, reason: existing === undefined
      ? "Pass `components`: a non-empty array of A2UI components, one of them with id \"root\"."
      : "Pass `components` to redraw the card, or `data` / `patch` to move what it shows." };
  }
  if (input.components.length > SHOW_UI_MAX_COMPONENTS) {
    return { ok: false, reason: `A card holds at most ${SHOW_UI_MAX_COMPONENTS} components; this one has ${input.components.length}. Split it, or show less.` };
  }
  const components: Record<string, unknown>[] = [];
  for (const raw of input.components) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "Every component is an object with `id` and `component`." };
    const component = normalizeComponent(raw as Record<string, unknown>);
    if (typeof component.id !== "string" || component.id === "") return { ok: false, reason: "Every component needs a string `id`." };
    if (typeof component.component !== "string" || !names.has(component.component)) {
      return {
        ok: false,
        reason: `Component "${String(component.component)}" (${component.id}) is not in the catalog. Available: ${SHOW_UI_COMPONENTS.join(", ")}.`,
      };
    }
    if (component.component === "FilePreview") {
      // The page's file route guards the work directory too; refusing here tells the agent why.
      const path = String(component.path ?? "");
      if (!path.startsWith(`${work}/`) || path.split("/").includes("..")) {
        return { ok: false, reason: `FilePreview ${component.id}: \`path\` is an absolute path under ${work}; "${path}" is not.` };
      }
    }
    if (component.component === "Link") {
      const to = String(component.to ?? "");
      const okTarget = (to.startsWith(`${work}/`) && !to.split("/").includes("..")) || /^t\d+$/.test(to) || /^vr-[a-f0-9]{8}$/.test(to) || /^https?:\/\/\S+$/.test(to);
      if (!okTarget) return { ok: false, reason: `Link ${component.id}: \`to\` is a file under ${work}, a task id like t12, a verification report id like vr-1a2b3c4d, or an http(s) URL; "${to}" is none of these.` };
    }
    const local = localFunction(component);
    if (local !== undefined) return { ok: false, reason: `Component ${component.id}: "${local}" is not a function a card may call. Available: ${SHOW_UI_FUNCTIONS.join(", ")}; actions are events (\`{"event": {"name": ...}}\`).` };
    components.push(component);
  }
  if (!components.some(component => component.id === SHOW_UI_ROOT)) {
    return { ok: false, reason: `One component must have id "${SHOW_UI_ROOT}"; it is the one the card shows.` };
  }
  // A redraw is stored as a card built from nothing; what goes to a page already showing it only
  // moves what the agent changed, so the person's own entries on the card stay (INV-3340).
  const whole = dataMessages(surfaceId, input, undefined);
  if (!whole.ok) return whole;
  const update: A2uiMessage = { version: "v0.9", updateComponents: { surfaceId, components } };
  const full: A2uiMessage[] = [{ version: "v0.9", createSurface: { surfaceId, catalogId: SHOW_UI_CATALOG_ID } }, update, ...whole.send];
  const reason = proveSurface(full);
  if (reason !== undefined) return { ok: false, reason };
  if (existing === undefined) return { ok: true, send: full, full };
  const moved = dataMessages(surfaceId, input, agentData(existing.messages));
  if (!moved.ok) return moved;
  return { ok: true, send: [update, ...moved.send], full };
}

/**
 * A call that only moves a card's data: what to send to a page showing it, and the card as it stands after. That is one
 * data message however often the data has moved, so a progress card moved a thousand times is stored and replayed as one card.
 */
function moveData(surfaceId: string, input: Pick<ShowUiInput, "data" | "patch">, before: readonly A2uiMessage[]): Compiled {
  const edits = dataMessages(surfaceId, input, agentData(before));
  if (!edits.ok) return edits;
  try {
    const value = agentData([...before, ...edits.send]);
    return { ok: true, send: edits.send, full: [...before.filter(message => !("updateDataModel" in message)), { version: "v0.9", updateDataModel: { surfaceId, path: "/", value } }] };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * A conversation's ShowUI calls read back in order, each as the card it left and what it changed on the way: the same two
 * lists the live call stored and sent (`compileSurface`). A call that carried only `data` or `patch` says nothing alone, so
 * read one by one it was left out, and a reload put the card back to how it was first drawn. Only calls the host accepted
 * are given to it. A move whose card began before the record does is `undefined`: there is nothing here to move.
 */
export class SurfaceReplay {
  private readonly showing = new Map<string, SurfaceDraw>();

  next(input: unknown): SurfaceDraw | undefined {
    const whole = surfaceDrawOf(input), args = (input ?? {}) as Omit<ShowUiInput, "surface"> & { surface?: unknown };
    const surfaceId = whole?.surfaceId ?? (typeof args.surface === "string" ? args.surface.trim() : ""), before = this.showing.get(surfaceId);
    if (whole?.close) { this.showing.delete(surfaceId); return whole; }
    const title = whole?.title ?? (typeof args.title === "string" && args.title.trim() !== "" ? args.title.trim() : before?.title), named = title !== undefined ? { title } : {};
    let drawn: SurfaceDraw | undefined;
    if (whole === undefined) {
      if (before === undefined || args.components !== undefined || (args.data === undefined && args.patch === undefined)) return undefined;
      const moved = moveData(surfaceId, args, before.messages);
      if (moved.ok) drawn = { surfaceId, ...named, messages: moved.full, moves: moved.send, still: true };
    } else if (before === undefined) drawn = whole;
    else {
      const moved = dataMessages(surfaceId, args as ShowUiInput, agentData(before.messages));
      if (moved.ok) drawn = { surfaceId, ...named, messages: whole.messages, moves: [...whole.messages.filter(message => "updateComponents" in message), ...moved.send] };
    }
    if (drawn !== undefined) this.showing.set(surfaceId, drawn);
    return drawn;
  }
}

const DISPLAY_ONLY_COMPONENTS = new Set([
  "Text", "Row", "Column", "List", "Card", "Divider", "Icon", "Table", "Tabs", "Modal",
  "Progress", "TaskProgress", "Markdown", "Code", "Chart", "FilePreview", "Badge", "KeyValue", "Stat", "Callout", "Link",
]);

function hasShowUIAction(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasShowUIAction);
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if ("action" in record || "onApprove" in record || "onReject" in record) return true;
  return Object.values(record).some(hasShowUIAction);
}

export function showUIRequiresPerson(input: Record<string, unknown>): boolean {
  if (input.close === true || input.components === undefined) return false;
  if (!Array.isArray(input.components)) return true;
  return input.components.some(raw => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return true;
    const component = normalizeComponent(raw as Record<string, unknown>);
    const name = typeof component.component === "string" ? component.component : "";
    if (!DISPLAY_ONLY_COMPONENTS.has(name) || hasShowUIAction(component)) return true;
    return name === "Table" && component.selectable === true;
  });
}

/**
 * The basic-catalog functions a card may call on the page: formatting, checks and logic, which
 * run as expressions in the renderer. `openUrl` is left out — a card does not open links by
 * itself; the person does (docs/79).
 */
export { SHOW_UI_FUNCTIONS };

/**
 * The data-model messages one call carries: `data` as the whole model, `patch` as paths.
 *
 * With nothing drawn yet (`before` undefined) `data` is set at the root. On a card already
 * showing, the root is not touched: setting it replaces the model, and with it what the person
 * typed, ticked or dragged on the card that the agent never changed (INV-3340). Only the paths
 * where `data` differs from the agent's last data are sent; a key it dropped is removed.
 */
function dataMessages(surfaceId: string, input: Pick<ShowUiInput, "data" | "patch">, before: Record<string, unknown> | undefined): { ok: true; send: A2uiMessage[] } | { ok: false; reason: string } {
  // The data model gets the same reading as component properties: a provider that wraps
  // every nested array as {"item": [...]} (INV-1285) otherwise leaves a Table with no rows.
  const whole = wholeDataMessages(surfaceId, input);
  if (!whole.ok || before === undefined) return whole;
  const send: A2uiMessage[] = [];
  for (const [index, message] of whole.send.entries()) {
    // The first message is `data` at the root when the call has data; a patch is sent as written.
    const edit = index === 0 && input.data !== undefined && "updateDataModel" in message ? message.updateDataModel : undefined;
    if (edit !== undefined) for (const change of dataEdits(before, edit.value, "")) send.push({ version: "v0.9", updateDataModel: { surfaceId, ...change } });
    else send.push(message);
  }
  return { ok: true, send };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Where `after` differs from `before`, as data-model edits: objects are walked key by key, any
 * other value (an array, a number, a string) is replaced whole when it changed. No `value` removes
 * the key (A2UI v0.9 keeps a null). A key that is empty cannot be addressed by a path and is skipped.
 */
function dataEdits(before: unknown, after: unknown, path: string): { path: string; value?: unknown }[] {
  if (!isRecord(before) || !isRecord(after)) return isDeepStrictEqual(before, after) ? [] : [{ path, value: after }];
  const edits: { path: string; value?: unknown }[] = [];
  const at = (key: string) => `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
  for (const key of Object.keys(before)) if (key !== "" && !(key in after)) edits.push({ path: at(key) });
  for (const key of Object.keys(after)) if (key !== "") edits.push(...dataEdits(before[key], after[key], at(key)));
  return edits;
}

/** The data the agent's own messages leave on a surface: what the page shows before anybody touches it. Written as the page's processor writes it. */
function agentData(messages: readonly A2uiMessage[]): Record<string, unknown> {
  const model = new DataModel();
  for (const message of messages) if ("updateDataModel" in message) model.set(message.updateDataModel.path, message.updateDataModel.value, true); // v0.9 keeps a null; no value removes
  const data = model.get<unknown>("/");
  return isRecord(data) ? data : {};
}

/** The name of a client-side function call anywhere in a component's actions, if one is there. */
function localFunction(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    for (const item of value) { const found = localFunction(item); if (found !== undefined) return found; }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const call = record.functionCall ?? (typeof record.call === "string" ? record : undefined);
  if (call !== null && typeof call === "object") {
    const name = String((call as Record<string, unknown>).call ?? "functionCall");
    if (!SHOW_UI_FUNCTIONS.includes(name)) return name;
  }
  for (const key of Object.keys(record)) {
    if (key === "component" || key === "id") continue;
    const found = localFunction(record[key]);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Runs the messages through the page's own processor; the first complaint is the reason. */
export function proveSurface(messages: readonly A2uiMessage[]): string | undefined {
  const processor = new MessageProcessor([showUiCatalog()], undefined, { validationConfig: STRICT_VALIDATION });
  try {
    processor.processMessages(messages as never);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    processor.dispose();
  }
}

export const ACTION_LINE = /^\[Action "([^"]+)" on card ([^\s:\]]+)(?:: (.*))?\]$/s;

/** The reverse of `actionText`, for whoever receives the line and wants the parts. */
export function parseActionText(text: string): { name: string; surfaceId: string; context?: Record<string, unknown> } | undefined {
  const match = ACTION_LINE.exec(text.trim());
  if (match === null) return undefined;
  const [, name, surfaceId, raw] = match;
  if (raw === undefined) return { name: name!, surfaceId: surfaceId! };
  try {
    const context = JSON.parse(raw) as unknown;
    return context !== null && typeof context === "object" && !Array.isArray(context)
      ? { name: name!, surfaceId: surfaceId!, context: context as Record<string, unknown> }
      : { name: name!, surfaceId: surfaceId! };
  } catch {
    return { name: name!, surfaceId: surfaceId! };
  }
}

// ── the ledger ────────────────────────────────────────────────────────────────────

export const LEDGER_KIND: LedgerKind = "state";

export function surfaceLedgerPath(): string {
  return process.env.AGENTBOX_SURFACES_LOG ?? join(agentboxHome(), "surfaces.jsonl");
}

type SurfaceLine = { kind: "surface"; record: SurfaceRecord } | { kind: "closed"; key: string };

function keyOf(agentId: string, conversation: string, surfaceId: string): string {
  return `${agentId}\u0000${conversation}\u0000${surfaceId}`;
}

/**
 * Which surfaces are showing, now. Same jsonl shape as the card ledger: append per
 * change, latest line per surface wins, a torn tail costs one line, closed stays closed.
 */
export class SurfaceLedger {
  private readonly byKey = new Map<string, SurfaceRecord>();
  private lines = 0;
  private readonly compactAt = envNumber("AGENTBOX_SURFACES_COMPACT_AT", 2_000);

  constructor(
    private readonly path: string | null = surfaceLedgerPath(),
    private readonly onWarn: (message: string) => void = () => {}
  ) {
    this.replay();
  }

  record(record: SurfaceRecord): void {
    this.byKey.set(keyOf(record.agentId, record.conversation, record.surfaceId), record);
    this.append({ kind: "surface", record });
  }

  get(agentId: string, conversation: string, surfaceId: string): SurfaceRecord | undefined {
    const record = this.byKey.get(keyOf(agentId, conversation, surfaceId));
    return record === undefined ? undefined : { ...record, messages: [...record.messages] };
  }

  /** Every surface showing, newest last; narrowed to one agent when asked. */
  list(agentId?: string): SurfaceRecord[] {
    return [...this.byKey.values()].filter(record => agentId === undefined || record.agentId === agentId).map(record => ({ ...record, messages: [...record.messages] }));
  }

  close(agentId: string, conversation: string, surfaceId: string): void {
    const key = keyOf(agentId, conversation, surfaceId);
    if (!this.byKey.delete(key)) return;
    this.append({ kind: "closed", key });
  }

  private append(line: SurfaceLine): void {
    if (this.path === null) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendLine(this.path, JSON.stringify(line));
      this.lines += 1;
      if (this.lines > this.compactAt) this.compact();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`surfaces: cannot write ${this.path} (${detail})`);
    }
  }

  private replay(): void {
    if (this.path === null || !existsSync(this.path)) return;
    try {
      let lines = 0;
      for (const raw of readFileSync(this.path, "utf8").split("\n")) {
        if (raw.trim() === "") continue;
        lines += 1;
        try {
          const line = JSON.parse(raw) as SurfaceLine;
          if (line.kind === "closed" && typeof line.key === "string") {
            this.byKey.delete(line.key);
          } else if (line.kind === "surface" && typeof line.record?.surfaceId === "string") {
            this.byKey.set(keyOf(line.record.agentId, line.record.conversation, line.record.surfaceId), line.record);
          }
        } catch {
          // A torn last line costs one update, not the ledger.
        }
      }
      this.lines = lines;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`surfaces: cannot read ${this.path} (${detail})`);
    }
  }

  private compact(): void {
    if (this.path === null) return;
    try {
      const kept = [...this.byKey.values()].map(record => JSON.stringify({ kind: "surface", record } satisfies SurfaceLine));
      const temp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(temp, kept.length > 0 ? `${kept.join("\n")}\n` : "", "utf8");
      renameSync(temp, this.path);
      this.lines = kept.length;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.onWarn(`surfaces: cannot compact ${this.path} (${detail})`);
    }
  }
}
