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
import { BASIC_COMPONENTS, BASIC_FUNCTIONS, Catalog, MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core/v0_9";
import { LUMENBOX_COMPONENTS } from "./show-ui-components.ts";
import { SHOW_UI_FUNCTIONS } from "./show-ui-functions.ts";
import { agentboxHome, envNumber } from "../config.ts";
import { appendLine, type LedgerKind } from "./jsonl.ts";
import { DOCKER_WORK } from "./box-paths.ts";

import { type A2uiMessage, actionText, SHOW_UI_CATALOG_ID, SHOW_UI_COMPONENTS, SHOW_UI_PROTOCOL, SHOW_UI_ROOT } from "./show-ui-catalog.ts";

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
  const before = existing === undefined ? undefined : agentData(existing);
  if (input.components === undefined && existing !== undefined && (input.data !== undefined || input.patch !== undefined)) {
    const edits = dataMessages(surfaceId, input, before);
    if (!edits.ok) return edits;
    const full = [...existing.messages, ...edits.send];
    const reason = proveSurface(full);
    if (reason !== undefined) return { ok: false, reason };
    return { ok: true, send: edits.send, full };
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
  const moved = dataMessages(surfaceId, input, before);
  if (!moved.ok) return moved;
  return { ok: true, send: [update, ...moved.send], full };
}

/**
 * What a model actually sends, read as what it meant. Two shapes seen on the first live run
 * (2026-10-19, MiniMax through its Anthropic-compatible endpoint): every array nested inside
 * the untyped component object arrived as `{"item": [...]}` — the provider's encoding, not
 * the model's choice, and the model could not fix it however it rewrote the call — and the
 * first attempt named the kind `type` rather than `component`. A schema does not bind a
 * model; the reader takes what was meant. No catalog property is called `item`, so the
 * unwrap cannot eat a real value.
 */
export function normalizeComponent(component: Record<string, unknown>): Record<string, unknown> {
  const unwrapped = unwrapItems(component) as Record<string, unknown>;
  // An Approve is always the same pair of presses (INV-1280); the agent names them only when
  // it wants a context on them.
  if ((unwrapped.component ?? unwrapped.type) === "FilePreview" && typeof unwrapped.path === "string") unwrapped.path = unwrapped.path.trim();
  if ((unwrapped.component ?? unwrapped.type) === "Approve") {
    // `context` at the top of an Approve is what a model writes first (seen live, 2026-10-19:
    // refused twice, then the agent dropped the context and the press came back empty). It is
    // the context of both presses.
    const shared = unwrapped.context !== null && typeof unwrapped.context === "object" && !Array.isArray(unwrapped.context) ? (unwrapped.context as Record<string, unknown>) : undefined;
    delete unwrapped.context;
    if (unwrapped.onApprove === undefined) unwrapped.onApprove = { event: { name: "approve", ...(shared !== undefined ? { context: shared } : {}) } };
    if (unwrapped.onReject === undefined) unwrapped.onReject = { event: { name: "reject", ...(shared !== undefined ? { context: shared } : {}) } };
  }
  if (typeof unwrapped.component !== "string" && typeof unwrapped.type === "string") {
    const { type, ...rest } = unwrapped;
    return { ...rest, component: type };
  }
  return unwrapped;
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

/** The boolean properties across the catalog; a provider that sends them as strings is read as meant. */
const BOOLEAN_KEYS = new Set(["selectable", "sortable", "filterable", "enableDate", "enableTime", "close", "sendDataModel"]);

function unwrapItems(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(unwrapItems);
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 1 && keys[0] === "item") {
    // Seen 2026-10-19: a list of four columns arrived as {item: [A, {item: [B, {item: [C, {item: D}]}]}]},
    // a chain; unwrapping each link leaves nested arrays, and the list is their flattening. No
    // catalog property is an array of arrays, so flattening cannot eat a real shape.
    const inner = unwrapItems(record.item);
    return Array.isArray(inner) ? inner.flat(Infinity) : [inner];
  }
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const value = unwrapItems(record[key]);
    // "true"/"false" where the schema says boolean (also seen live): read as what was meant.
    out[key] = BOOLEAN_KEYS.has(key) && (value === "true" || value === "false") ? value === "true" : value;
  }
  return out;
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
function dataMessages(surfaceId: string, input: ShowUiInput, before: Record<string, unknown> | undefined): { ok: true; send: A2uiMessage[] } | { ok: false; reason: string } {
  const send: A2uiMessage[] = [];
  // The data model gets the same reading as component properties: a provider that wraps
  // every nested array as {"item": [...]} (INV-1285) otherwise leaves a Table with no rows.
  if (input.data !== undefined) {
    const data = unwrapItems(input.data);
    if (!isRecord(data)) return { ok: false, reason: "`data` is an object; components bind to it with {\"path\": \"/key\"}." };
    if (before === undefined) send.push({ version: "v0.9", updateDataModel: { surfaceId, path: "/", value: data } });
    else for (const edit of dataEdits(before, data, "")) send.push({ version: "v0.9", updateDataModel: { surfaceId, ...edit } });
  }
  if (input.patch !== undefined) {
    if (!Array.isArray(input.patch)) return { ok: false, reason: "`patch` is an array of {path, value}, paths like \"/steps/1/status\"." };
    for (const raw of input.patch as unknown[]) {
      const edit = (raw ?? {}) as { path?: unknown; value?: unknown };
      if (typeof edit.path !== "string" || !edit.path.startsWith("/")) return { ok: false, reason: "Every patch has a `path` starting with \"/\" and a `value`." };
      send.push({ version: "v0.9", updateDataModel: { surfaceId, path: edit.path, value: unwrapItems(edit.value) } });
    }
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

/** The data model the agent's own messages leave on a surface: what the page shows before anybody touches it. */
function agentData(existing: SurfaceRecord): Record<string, unknown> {
  const processor = new MessageProcessor([showUiCatalog()], undefined, { validationConfig: STRICT_VALIDATION });
  try {
    processor.processMessages(existing.messages as never);
    const data = processor.getSurface(existing.surfaceId)?.dataModel.get("/") as unknown;
    return isRecord(data) ? structuredClone(data) : {};
  } catch {
    return {};
  } finally {
    processor.dispose();
  }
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
