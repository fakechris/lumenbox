/**
 * What the model is told about ShowUI, read off what the host validates with (docs/79 §4).
 *
 * The description used to be one string written by hand, and it had fallen behind the catalog: a
 * ChoicePicker, a CheckBox, a Slider, a DateTimeInput, Tabs, a Modal and an Icon were each taught
 * without a property they cannot do without, so a card written as told was refused. Here the names,
 * the properties, which of them may be left out, the words an enum takes and the functions with
 * their arguments all come from `showUiCatalog()`, the catalog `compileSurface` proves a card
 * against. What a schema cannot say (what a property is for) is a short note in `TAUGHT`.
 *
 * Every turn pays for this text, so not everything the catalog has is in it. What stays out is
 * named in `LEFT_OUT`; `guideGaps()` lists whatever is in neither, and show-ui-guide.test.ts fails
 * on it, so a component or a property added later is taught or left out by somebody's decision.
 */

import type Anthropic from "@anthropic-ai/sdk";
import type { ZodTypeAny } from "zod";
import { DOCKER_WORK } from "./box-paths.ts";
import { SHOW_UI_ITEMS } from "./show-ui-components.ts";
import { actionText, SHOW_UI_COMPONENTS, SHOW_UI_FUNCTIONS, SHOW_UI_ROOT, showUiCatalog } from "./show-ui.ts";

type Shape = Record<string, ZodTypeAny>;
type Notes = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The examples, as the data they are: the text prints them and the tests draw them, so neither can be right alone. */
export const SHOW_UI_EXAMPLES = {
  card: [
    { id: SHOW_UI_ROOT, component: "Column", children: ["t", "go"] },
    { id: "t", component: "Text", text: "Ready?" },
    { id: "go", component: "Button", child: "gol", action: { event: { name: "go" } } },
    { id: "gol", component: "Text", text: "Go" },
  ],
  field: { path: "/field" },
  picked: { path: "/picked" },
  action: { event: { name: "pick", context: { choice: "a" } } },
  fieldContext: { name: { path: "/name" } },
  // biome-ignore lint/suspicious/noTemplateCurlyInString: A2UI's own interpolation, resolved on the page.
  computed: { call: "formatString", args: { value: "${multiply(a: ${/n}, b: 40)} g" } },
  patch: [{ path: "/steps/1/status", value: "done" }],
} as const;
const shown = (example: unknown): string => JSON.stringify(example);
const EX = SHOW_UI_EXAMPLES;

/**
 * The optional properties worth a turn's tokens, and what a property is for where its name does not say. A required
 * property is taught whether or not it is here. The order is the order it is told in.
 */
const TAUGHT: Notes = {
  Text: { text: "simple Markdown", variant: "" },
  Button: { child: "of a Text", action: shown(EX.action) },
  TextField: { label: "", value: "" },
  ChoicePicker: { options: "", value: "the chosen values", label: "", variant: "" },
  Slider: { value: "", max: "", min: "", label: "" },
  DateTimeInput: { value: "", label: "", enableDate: "", enableTime: "" },
  Icon: { name: "check, warning, info, error, ..." },
  Table: {
    rows: "inline or bound", columns: "only to order or name them, else the rows' fields",
    selectable: "", value: `the chosen keys, bound ${shown(EX.picked)}`, caption: "",
  },
  Progress: { steps: "", value: "0-100", title: "", label: "" },
  Code: { text: "", language: "", variant: "", title: "" },
  Approve: { title: "", detail: "" },
  Chart: { points: "", kind: "", unit: "", title: "" },
  FilePreview: { path: `under ${DOCKER_WORK}` },
  Badge: { text: "", tone: "" },
  Stat: { label: "", value: "a string", unit: "", delta: "", tone: "" },
  Callout: { text: "Markdown", title: "", tone: "" },
  Link: { to: "a box file path, a task id like t12, or an http(s) URL", text: "" },
};

/** What a component takes that is no property of its schema: `normalizeComponent` reads it. */
const READ_AS: Notes = {
  Approve: { context: "rides on both presses, which come back as approve/reject" },
};

/**
 * In the catalog and not in the text, on purpose. `*` is any component's. A dotted name is a field of a list's items.
 */
export const LEFT_OUT: Readonly<Record<string, readonly string[]>> = {
  // Layout weights, screen reader words and field checks: a card works without them, and each would be said fifteen times.
  "*": ["weight", "accessibility", "checks"],
  // How it is laid out or styled. The default is the one we want.
  Row: ["justify", "align"], Column: ["justify", "align"], List: ["direction", "align", "listStyle"], Divider: ["axis"], Button: ["variant"],
  ChoicePicker: ["displayStyle", "filterable"], Chart: ["height"], FilePreview: ["title", "lines"],
  // `obscured` is a password box, and a secret is AskSecret's to take, not a card's.
  TextField: ["variant", "validationRegexp"],
  DateTimeInput: ["min", "max"],
  // The first column is the key, a heading sorts, and a number column is right-aligned already.
  Table: ["rowKey", "sortable", "columns.align"],
  // The page and the chat have their own words for the two presses; `context` covers what onApprove/onReject are for.
  Approve: ["approveLabel", "rejectLabel", "onApprove", "onReject"],
  // Never taught since it came in (INV-1787): a task's progress already shows on the task itself.
  TaskProgress: ["taskId"],
};

/** The components and functions the text does not name. */
export const LEFT_OUT_COMPONENTS: readonly string[] = ["TaskProgress"];
/** What a field's `checks` call, which are left out above. */
export const LEFT_OUT_FUNCTIONS: readonly string[] = ["required", "regex", "length", "numeric", "email"];
/** Arguments with a default, or another language's plural forms. */
const LEFT_OUT_ARGUMENTS: readonly string[] = ["grouping", "zero", "two", "few", "many"];

/** A schema without its optional, default and refinement wrappers. */
function bare(schema: ZodTypeAny): ZodTypeAny {
  let inner = schema;
  for (;;) {
    const def = inner._def as { innerType?: ZodTypeAny; schema?: ZodTypeAny };
    const next = def.innerType ?? def.schema;
    if (next === undefined) return inner;
    inner = next;
  }
}

/** The fields of an object schema, or none. */
function shapeOf(schema: ZodTypeAny): Shape {
  const inner = bare(schema) as ZodTypeAny & { shape?: Shape };
  return inner._def.typeName === "ZodObject" ? inner.shape ?? {} : {};
}

/** The fields of a list's items: from the list's own schema, or for a bound list from SHOW_UI_ITEMS. */
function itemsOf(component: string, property: string, schema: ZodTypeAny): Shape {
  const inner = bare(schema);
  if (inner._def.typeName === "ZodArray") return shapeOf(inner._def.type as ZodTypeAny);
  const bound = SHOW_UI_ITEMS[component]?.[property];
  return bound === undefined ? {} : shapeOf(bound);
}

/** A2UI marks a reference to another component in the property's own description. */
const refers = (schema: ZodTypeAny, to: "ComponentId" | "ChildList"): boolean => (schema.description ?? "").startsWith(`REF:#/$defs/${to}`);

/** What a property holds, as far as its schema says: an id, the words it takes, a list's fields. */
function kindOf(component: string, property: string, schema: ZodTypeAny, told: Set<string>): string {
  if (refers(schema, "ComponentId")) return "id";
  if (refers(schema, "ChildList")) return "ids";
  const inner = bare(schema);
  if (inner._def.typeName === "ZodEnum") {
    // The same words under the same name (a `tone`) are given where they first come up.
    const words = (inner._def.values as string[]).join("|"), key = `${property.split(".").at(-1)}: ${words}`;
    if (told.has(key)) return "";
    told.add(key);
    return words;
  }
  const fields = Object.entries(itemsOf(component, property, schema)).filter(([name]) => !(LEFT_OUT[component] ?? []).includes(`${property}.${name}`));
  return fields.length === 0 ? "" : `[{${fields.map(([name, field]) => said(name, field.isOptional(), kindOf(component, `${property}.${name}`, field, told), " ")).join(", ")}}]`;
}

const said = (name: string, optional: boolean, what: string, colon = ": "): string => `${name}${optional ? "?" : ""}${what === "" ? "" : `${colon}${what}`}`;

/** One component's properties as the text gives them, `""` when it needs none. */
function propertiesOf(name: string, shape: Shape, told: Set<string>): string {
  const notes = TAUGHT[name] ?? {};
  const required = Object.keys(shape).filter(property => !shape[property]!.isOptional() && !(property in notes));
  const parts = [...required, ...Object.keys(notes).filter(property => property in shape)].map(property =>
    said(property, shape[property]!.isOptional(), [kindOf(name, property, shape[property]!, told), notes[property] ?? ""].filter(part => part !== "").join(" ")));
  for (const [property, note] of Object.entries(READ_AS[name] ?? {})) parts.push(said(property, true, note));
  return parts.join("; ");
}

/** Neighbours that take the same things are said once: "Row/Column/List(children: ids)". */
function grouped(entries: readonly (readonly [name: string, takes: string])[]): string {
  const groups: { names: string[]; takes: string }[] = [];
  for (const [name, takes] of entries) {
    const last = groups.at(-1);
    if (last !== undefined && last.takes === takes) last.names.push(name);
    else groups.push({ names: [name], takes });
  }
  return groups.map(group => `${group.names.join("/")}(${group.takes})`).join(", ");
}

function componentsText(): string {
  const catalog = showUiCatalog().components, told = new Set<string>();
  return grouped(SHOW_UI_COMPONENTS.filter(name => catalog.has(name) && !LEFT_OUT_COMPONENTS.includes(name))
    .map(name => [name, propertiesOf(name, shapeOf(catalog.get(name)!.schema as ZodTypeAny), told)] as const));
}

/** The functions under what they give: a card is refused when a Text is given a number or a yes/no. */
function functionsText(): string {
  const catalog = showUiCatalog().functions;
  const taught = SHOW_UI_FUNCTIONS.filter(name => catalog.has(name) && !LEFT_OUT_FUNCTIONS.includes(name));
  const kinds = [...new Set(taught.map(name => catalog.get(name)!.returnType))];
  return kinds.map(kind => `${kind}: ${grouped(taught.filter(name => catalog.get(name)!.returnType === kind).map(name => {
    const shape = shapeOf(catalog.get(name)!.schema as ZodTypeAny);
    const args = Object.keys(shape).filter(arg => !LEFT_OUT_ARGUMENTS.includes(arg));
    return [name, args.map(arg => said(arg, shape[arg]!.isOptional(), "")).join(", ")] as const;
  }))}`).join("; ");
}

/** Whatever the catalog has that is neither taught nor left out, and whatever the tables name that the catalog has not. */
export function guideGaps(): string[] {
  const gaps: string[] = [];
  const catalog = showUiCatalog();
  for (const [name, api] of catalog.components) {
    const shape = shapeOf(api.schema as ZodTypeAny);
    const everywhere = LEFT_OUT["*"]!, here = LEFT_OUT[name] ?? [], notes = TAUGHT[name] ?? {};
    const known = Object.entries(shape).flatMap(([property, schema]) => [property, ...Object.keys(itemsOf(name, property, schema)).map(field => `${property}.${field}`)]);
    for (const [property, schema] of Object.entries(shape)) {
      const left = everywhere.includes(property) || here.includes(property);
      if (!left && !(property in notes) && schema.isOptional()) gaps.push(`${name}.${property} is neither taught nor left out`);
      if (left && property in notes) gaps.push(`${name}.${property} is both taught and left out`);
      if (left && !schema.isOptional() && !LEFT_OUT_COMPONENTS.includes(name)) gaps.push(`${name}.${property} is required and left out`);
    }
    for (const property of [...Object.keys(notes), ...here]) if (!known.includes(property)) gaps.push(`${name}.${property} is not in the catalog`);
  }
  for (const name of [...Object.keys(TAUGHT), ...Object.keys(READ_AS), ...Object.keys(LEFT_OUT), ...LEFT_OUT_COMPONENTS]) {
    if (name !== "*" && !catalog.components.has(name)) gaps.push(`${name} is not in the catalog`);
  }
  for (const name of LEFT_OUT_FUNCTIONS) if (!catalog.functions.has(name)) gaps.push(`${name}() is not in the catalog`);
  return gaps;
}

function description(): string {
  return "Show the person a card you compose when prose would make them squint. Use one when you are " +
    "comparing three or more options side by side, showing a table of five or more rows, reporting " +
    "progress through several steps, or asking the person to pick or approve something with a press. " +
    "Otherwise answer in text. It renders in the app and, as far as it can, in their chat.\n\n" +
    `\`components\` is an A2UI v0.9 component list; one has id "${SHOW_UI_ROOT}"; an id names another component, and ids is a plain JSON array of them. ` +
    `? marks what may be left out: the default is good. What the person fills in is a \`value\` bound as ${shown(EX.field)}. Available: ${componentsText()}. ` +
    "Anything else is refused with the reason.\n\n" +
    "Do not repeat `title` as a heading inside the card. A board card: a Row of three Stat, a Table with a badge status column, " +
    `a Callout for the one thing that must not be missed, an Approve. A complete card:\n${shown(EX.card)}\n\n` +
    `A press comes back as a message like \`${actionText({ ...EX.action.event, surfaceId: "s1" })}\` — your event name and context; ` +
    `to get a field's value back, bind it in the context: ${shown(EX.fieldContext)}. ` +
    "Your turn does not end: say what the card is for in a line and continue, or stop if you are waiting on it. " +
    "The same `surface` again: new `components` redraw it; only `data` or `patch` moves what it shows (a Progress between " +
    "tool calls) and keeps what the person entered; `close: true` removes it. A property may be computed on the page from the card's " +
    `data: ${shown(EX.computed)}; functions giving a ${functionsText()}. Use AskUser for a ` +
    "plain question; use this when the shape of the information is the point.";
}

let tool: Anthropic.Tool | undefined;

/** The ShowUI tool as the model is given it. Built once: the catalog does not change while the host runs. */
export function showUiTool(): Anthropic.Tool {
  tool ??= {
    name: "ShowUI",
    description: description(),
    input_schema: {
      type: "object",
      properties: {
        surface: { type: "string", description: "Your id for this card: short, stable, e.g. \"plan\" or \"options-1\"." },
        components: {
          type: "array",
          description: "The A2UI components: the whole card each time.",
          items: { type: "object" },
        },
        data: { type: "object", description: "Data model; components bind to it with {\"path\": \"/key\"}." },
        patch: { type: "array", description: `Edits to an existing card's data by path, without \`components\`: ${shown(EX.patch)}.`, items: { type: "object" } },
        title: { type: "string", description: "The card's title line. Defaults to your name." },
        close: { type: "boolean", description: "Remove the card instead of drawing it." },
      },
      required: ["surface"],
    },
  };
  return tool;
}
