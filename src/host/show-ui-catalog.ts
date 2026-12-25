/**
 * What the host and the page agree on about ShowUI cards, with no Node in it: this file
 * is bundled into the browser (src/web/a2ui-entry.ts) as well as imported by the host.
 */

export const SHOW_UI_CATALOG_ID = "https://lumenbox.dev/a2ui/catalog.json";
export const SHOW_UI_PROTOCOL = "v0.9";

/** The components a card may use, in the order the basic catalog lists them. */
/** The basic-catalog components a card may use, in the order the catalog lists them. */
export const SHOW_UI_BASIC_COMPONENTS: readonly string[] = [
  "Text", "Row", "Column", "List", "Card", "Divider", "Button", "TextField", "CheckBox", "ChoicePicker",
  "Tabs", "Modal", "Slider", "DateTimeInput", "Icon",
];

/** lumenbox's own (INV-1280), schemas in show-ui-components.ts. */
export const SHOW_UI_LUMENBOX_COMPONENTS: readonly string[] = ["Table", "Progress", "TaskProgress", "Markdown", "Code", "Approve", "Chart", "FilePreview", "Badge", "KeyValue", "Stat", "Callout", "Link"];

/** Every component a card may use. */
export const SHOW_UI_COMPONENTS: readonly string[] = [...SHOW_UI_BASIC_COMPONENTS, ...SHOW_UI_LUMENBOX_COMPONENTS];

/** A Table column as drawn: the agent's, or one read off the rows. */
export interface TableColumn { key: string; label: string; align?: "start" | "end"; kind?: "text" | "badge" | "number" | "link" }

/**
 * A Table's columns. Named by the agent when it cares about order and headings; otherwise every
 * field the rows carry, in the order they first appear, headed by its own name, and a field that
 * is a number in every row that has it is a number column (INV-3342). One reading for the page
 * and for a chat's text, so the two never show different columns.
 */
export function tableColumns(columns: unknown, rows: unknown): TableColumn[] {
  if (Array.isArray(columns) && columns.length > 0) return columns as TableColumn[];
  const list = Array.isArray(rows) ? rows.filter((row): row is Record<string, unknown> => row !== null && typeof row === "object" && !Array.isArray(row)) : [];
  const keys: string[] = [];
  for (const row of list) for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key);
  return keys.map(key => {
    const values = list.map(row => row[key]).filter(value => value !== undefined && value !== null && value !== "");
    return values.length > 0 && values.every(value => typeof value === "number") ? { key, label: key, kind: "number" as const } : { key, label: key };
  });
}

/** The component the surface renders first; A2UI's convention, made a rule here. */
export const SHOW_UI_ROOT = "root";

/** One A2UI v0.9 server-to-client message, as the page's processor takes it. */
export type A2uiMessage =
  | { version: "v0.9"; createSurface: { surfaceId: string; catalogId: string } }
  | { version: "v0.9"; updateComponents: { surfaceId: string; components: Record<string, unknown>[] } }
  | { version: "v0.9"; updateDataModel: { surfaceId: string; path: string; value?: unknown } }
  | { version: "v0.9"; deleteSurface: { surfaceId: string } };

/** What a ShowUI call draws from nothing: stored whole by the live path, drawn by the page on replay (`surfaceDrawOf`). */
export interface SurfaceDraw {
  surfaceId: string;
  title?: string;
  messages: A2uiMessage[];
  /** What the call changed on a card already showing; absent when it began the card. */
  moves?: A2uiMessage[];
  /** The call moved the card's data and did not draw it: the card stays where it was drawn. */
  still?: true;
  close?: boolean;
}

/**
 * One ShowUI call on a card, by the id of the call that made it: the first of a list begins the card, each later one is
 * what it changed. `began` is the call that began the card, where the list starts later than that.
 */
export interface SurfaceCall { call: string; began?: string; messages: A2uiMessage[] }

/**
 * The data-model messages that build a call's data from nothing: `data` at the root, then `patch` by path, read the way
 * components are (`unwrapItems`). What the live path stores as the whole card and what a replay draws are both this.
 */
export function wholeDataMessages(surfaceId: string, input: { data?: unknown; patch?: unknown }): { ok: true; send: A2uiMessage[] } | { ok: false; reason: string } {
  const send: A2uiMessage[] = [];
  if (input.data !== undefined) {
    const data = unwrapItems(input.data);
    if (data === null || typeof data !== "object" || Array.isArray(data)) return { ok: false, reason: "`data` is an object; components bind to it with {\"path\": \"/key\"}." };
    send.push({ version: "v0.9", updateDataModel: { surfaceId, path: "/", value: data } });
  }
  if (input.patch !== undefined) {
    if (!Array.isArray(input.patch)) return { ok: false, reason: "`patch` is an array of {path, value}, paths like \"/steps/1/status\"." };
    for (const raw of input.patch as unknown[]) {
      const edit = (raw ?? {}) as { path?: unknown; value?: unknown };
      if (typeof edit.path !== "string" || !edit.path.startsWith("/")) return { ok: false, reason: "Every patch has a `path` starting with \"/\" and a `value`." };
      // The root is every field at once, what the person typed among them: that is `data`, which is sent only where it differs (INV-3340).
      if (/^\/+$/.test(edit.path)) return { ok: false, reason: "A patch changes one path below the root, like \"/steps/1/status\"; to give the card new data as a whole, pass `data`." };
      send.push({ version: "v0.9", updateDataModel: { surfaceId, path: edit.path, value: unwrapItems(edit.value) } });
    }
  }
  return { ok: true, send };
}

/**
 * The messages one ShowUI call stands for, built from nothing: the one definition of a card's whole draw (INV-3357). The live
 * path (`compileSurface`) validates the components and stores exactly this; the page replays a transcript from it. Until
 * INV-3357 the replay skipped `normalizeComponent`, so a card the host had accepted (an Approve's `context`, a provider's
 * `{"item": [...]}` arrays) drew once and turned into a validation error when the page read the record. Validation is not
 * repeated here: a call the host refused is left out by the transcript, from its result.
 */
export function surfaceDrawOf(input: unknown): SurfaceDraw | undefined {
  const args = (input ?? {}) as { surface?: unknown; components?: unknown; data?: unknown; patch?: unknown; title?: unknown; close?: unknown };
  const surfaceId = typeof args.surface === "string" ? args.surface.trim() : "";
  if (surfaceId === "") return undefined;
  const title = typeof args.title === "string" && args.title.trim() !== "" ? args.title.trim() : undefined;
  if (args.close === true) {
    return { surfaceId, ...(title !== undefined ? { title } : {}), messages: [{ version: "v0.9", deleteSurface: { surfaceId } }], close: true };
  }
  if (!Array.isArray(args.components) || args.components.length === 0) return undefined;
  const components = args.components
    .filter((component): component is Record<string, unknown> => component !== null && typeof component === "object" && !Array.isArray(component))
    .map(normalizeComponent);
  const data = wholeDataMessages(surfaceId, args);
  if (!data.ok) return undefined;
  const messages: A2uiMessage[] = [
    { version: "v0.9", createSurface: { surfaceId, catalogId: SHOW_UI_CATALOG_ID } },
    { version: "v0.9", updateComponents: { surfaceId, components } },
    ...data.send,
  ];
  return { surfaceId, ...(title !== undefined ? { title } : {}), messages };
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


/** The boolean properties across the catalog; a provider that sends them as strings is read as meant. */
const BOOLEAN_KEYS = new Set(["selectable", "sortable", "filterable", "enableDate", "enableTime", "close", "sendDataModel"]);

export function unwrapItems(value: unknown): unknown {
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


/** How a person's press on a card reaches the agent: as one line of an ordinary message. */
export function actionText(action: { name: string; surfaceId: string; context?: Record<string, unknown> }): string {
  const context = action.context !== undefined && Object.keys(action.context).length > 0 ? `: ${JSON.stringify(action.context)}` : "";
  return `[Action "${action.name}" on card ${action.surfaceId}${context}]`;
}
