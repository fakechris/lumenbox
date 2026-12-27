/**
 * What the model is taught about ShowUI, held to what the host accepts. The tests read the text the
 * model reads, not the tables it is made from: a component written the way the text says has to be a
 * card, and the text has to say everything that card cannot do without. Before this, seven components
 * were taught without a required property and `patch` was taught and then dropped on the way in.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { ZodTypeAny } from "zod";
import { DataContext, MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core/v0_9";
import { surfaceCard } from "../channels/surface-card.ts";
import { LANG_CARD } from "./show-ui-lang.ts";
import { SHOW_UI_ITEMS } from "./show-ui-components.ts";
import { guideGaps, LEFT_OUT_COMPONENTS, LEFT_OUT_FUNCTIONS, SHOW_UI_EXAMPLES, showUiTool } from "./show-ui-guide.ts";
import { compileSurface, SHOW_UI_COMPONENTS, SHOW_UI_FUNCTIONS, showUiCatalog, type SurfaceRecord } from "./show-ui.ts";
import { dispatchTool } from "./tools.ts";

const text = showUiTool().description!;

/** Splits on a separator that is outside every bracket and quote. */
function split(source: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < source.length; i++) {
    if ("([{".includes(source[i]!)) depth++;
    else if (")]}".includes(source[i]!)) depth--;
    else if (depth === 0 && source.startsWith(separator, i)) { parts.push(source.slice(from, i)); from = i + separator.length; }
  }
  return [...parts, source.slice(from)].map(part => part.trim()).filter(part => part !== "");
}

interface Told { name: string; takes: { name: string; optional: boolean; what: string }[] }

/** `Row/Column/List(children: ids), Divider(), ...` as it reads. */
function told(list: string, between: string): Told[] {
  return split(list, ", ").flatMap(part => {
    const open = part.indexOf("(");
    const takes = split(part.slice(open + 1, -1), between).map(raw => {
      const [, name, mark, what] = /^(\w+)(\??)(?:: (.*))?$/s.exec(raw)!;
      return { name: name!, optional: mark === "?", what: what ?? "" };
    });
    return part.slice(0, open).split("/").map(name => ({ name, takes }));
  });
}

const componentsList = text.slice(text.indexOf("Available: ") + "Available: ".length, text.indexOf(". Anything else is refused"));
const functionsList = text.slice(text.indexOf("functions giving a ") + "functions giving a ".length, text.indexOf(". Use AskUser"));
const components = told(componentsList, "; ");
/** Each function with what it gives: `string: formatString(value), ...; boolean: ...`. */
const functions = split(functionsList, "; ").flatMap(group => {
  const [gives, list] = [group.slice(0, group.indexOf(": ")), group.slice(group.indexOf(": ") + 2)];
  return told(list, ", ").map(fn => ({ ...fn, gives }));
});
/** `tone` has its words where it first comes up and only its name after that. */
const wordsOf = (name: string): string | undefined => components.flatMap(entry => entry.takes).find(take => take.name === name && /^\w+\|/.test(take.what))?.what;

const bare = (schema: ZodTypeAny): ZodTypeAny => {
  const next = (schema._def.innerType ?? schema._def.schema) as ZodTypeAny | undefined;
  return next === undefined ? schema : bare(next);
};

/** A value for a property written the way the text describes it, or the plainest one its schema allows. */
function sample(component: string, property: string, what: string): unknown {
  if (what.startsWith("ids")) return ["leaf"];
  if (/^id\b/.test(what)) return "leaf";
  if (what.startsWith("{")) return JSON.parse(what);
  const words = /^[\w-]+(\|[\w-]+)+/.exec(what)?.[0];
  if (words !== undefined) return words.split("|")[0];
  const items = /^\[\{(.*?)\}\]/.exec(what)?.[1];
  if (items !== undefined) {
    return [Object.fromEntries(split(items, ", ").map(raw => {
      const [, name, , kind] = /^(\w+)(\??)(?: (.*))?$/.exec(raw)!;
      const words = kind ?? wordsOf(name!);
      return [name!, kind === "id" ? "leaf" : words?.includes("|") ? words.split("|")[0] : component === "Chart" && name === "value" ? 1 : "x"];
    }))];
  }
  if (component === "FilePreview") return "/home/box/work/a.md";
  if (component === "Link" && property === "to") return "t12";
  if (component === "Icon") return "check";
  if (component === "Approve" && property === "context") return { env: "prod" };
  if (component === "Table" && property === "rows") return [{ name: "a" }];
  if (what === "" && wordsOf(property) !== undefined) return wordsOf(property)!.split("|")[0];
  const schema = bare((showUiCatalog().components.get(component)!.schema as ZodTypeAny & { shape: Record<string, ZodTypeAny> }).shape[property]!);
  const kinds = schema._def.typeName === "ZodUnion" ? (schema._def.options as ZodTypeAny[]).map(option => bare(option)._def.typeName) : [schema._def.typeName];
  return kinds.includes("ZodString") ? "x" : kinds.includes("ZodNumber") ? 1 : kinds.includes("ZodBoolean") ? true : ["x"];
}

/** Draws one component, with a leaf Text when it refers to one. */
const draw = (component: string, properties: Record<string, unknown>) => compileSurface({
  surface: "s", components: [{ id: "root", component, ...properties }, ...(JSON.stringify(properties).includes('"leaf"') ? [{ id: "leaf", component: "Text", text: "leaf" }] : [])],
}, undefined);

test("everything in the catalog is taught or left out by name, so an addition is somebody's decision", () => {
  assert.deepEqual(guideGaps(), [], "teach it in TAUGHT, or name it in LEFT_OUT and say why");
  assert.deepEqual(components.map(component => component.name).sort(), SHOW_UI_COMPONENTS.filter(name => !LEFT_OUT_COMPONENTS.includes(name)).sort());
  assert.deepEqual(functions.map(fn => fn.name).sort(), SHOW_UI_FUNCTIONS.filter(name => !LEFT_OUT_FUNCTIONS.includes(name)).sort());
});

test("a component written with only what the text says it needs is a card; without any one of those it is refused", () => {
  for (const { name, takes } of components) {
    const needed = Object.fromEntries(takes.filter(take => !take.optional).map(take => [take.name, sample(name, take.name, take.what)]));
    const drawn = draw(name, needed);
    assert.ok(drawn.ok, `${name}: ${drawn.ok ? "" : drawn.reason}`);
    for (const property of Object.keys(needed)) {
      const { [property]: _, ...rest } = needed;
      const less = draw(name, rest);
      assert.ok(!less.ok, `${name} is drawn without ${property}, so the text should mark it ?`);
    }
  }
});

test("every optional property in the text is accepted as it is described, and so is every word it lists", () => {
  for (const { name, takes } of components) {
    const needed = Object.fromEntries(takes.filter(take => !take.optional).map(take => [take.name, sample(name, take.name, take.what)]));
    for (const take of takes) {
      const words = /^[\w-]+(\|[\w-]+)+/.exec(take.what)?.[0].split("|") ?? [sample(name, take.name, take.what)];
      for (const value of words) {
        const drawn = draw(name, { ...needed, [take.name]: value });
        assert.ok(drawn.ok, `${name}.${take.name} = ${JSON.stringify(value)}: ${drawn.ok ? "" : drawn.reason}`);
      }
    }
  }
  // The icons it names are icons, and a Stat's value is text even when it is a number.
  const icons = /Icon\(name: ([^)]*)\)/.exec(text)![1]!.split(", ").filter(icon => icon !== "...");
  for (const name of icons) assert.ok(draw("Icon", { name }).ok, name);
  assert.ok(!draw("Stat", { label: "open", value: 6 }).ok && draw("Stat", { label: "open", value: "6" }).ok);
});

test("a list that may be bound is described by the definition the page draws from", () => {
  for (const [component, lists] of Object.entries(SHOW_UI_ITEMS)) {
    for (const [property, schema] of Object.entries(lists)) {
      const what = components.find(entry => entry.name === component)!.takes.find(take => take.name === property)!.what;
      const item = (sample(component, property, what) as Record<string, unknown>[])[0]!;
      const parsed = (schema as ZodTypeAny & { strict(): ZodTypeAny }).strict().safeParse(item);
      assert.ok(parsed.success, `${component}.${property}: ${what}`);
      // Every field is told, and every word a field takes: `skipped` was drawn and never mentioned.
      const fields = (schema as ZodTypeAny & { shape: Record<string, ZodTypeAny> }).shape;
      assert.deepEqual(Object.keys(item).sort(), Object.keys(fields).sort(), `${component}.${property}`);
      for (const [name, field] of Object.entries(fields)) {
        const words = bare(field)._def.values as string[] | undefined;
        if (words !== undefined) assert.deepEqual((new RegExp(`\\b${name}\\?? ([\\w|]+)`).exec(what)?.[1] ?? wordsOf(name)!).split("|"), words, `${component}.${property}.${name}`);
      }
    }
  }
});

test("the examples in the text draw, on the processor the page uses", () => {
  for (const example of Object.values(SHOW_UI_EXAMPLES)) assert.ok(JSON.stringify(showUiTool()).includes(JSON.stringify(JSON.stringify(example)).slice(1, -1)), "an example nobody is shown");
  const complete = JSON.parse(text.slice(text.indexOf('{"surface":"p"'), text.indexOf("\n\nA press comes back")));
  const card = compileSurface(complete, undefined);
  assert.ok(card.ok, card.ok ? "" : card.reason);
  assert.match(surfaceCard({ surfaceId: complete.surface, agentName: "Ada", messages: card.full }).lines.join(" "), /Build/);
  // The board card it describes in words.
  const board = compileSurface({ surface: "board", components: [
    { id: "root", component: "Column", children: ["row", "t", "c", "a"] }, { id: "row", component: "Row", children: ["s1", "s2", "s3"] },
    ...["s1", "s2", "s3"].map(id => ({ id, component: "Stat", label: id, value: "3" })),
    { id: "t", component: "Table", rows: { path: "/rows" }, columns: [{ key: "task", label: "Task" }, { key: "status", label: "Status", kind: "badge" }], selectable: true, value: SHOW_UI_EXAMPLES.picked },
    { id: "c", component: "Callout", text: "One is late." }, { id: "a", component: "Approve", title: "Go on?", context: { rows: SHOW_UI_EXAMPLES.picked } },
  ], data: { rows: [{ task: "t1", status: "done" }], picked: ["t1"] } }, undefined);
  assert.ok(board.ok, board.ok ? "" : board.reason);
  assert.deepEqual(surfaceCard({ surfaceId: "board", agentName: "Ada", messages: board.full }).buttons.map(button => [button.name, button.context]),
    [["approve", { rows: ["t1"] }], ["reject", { rows: ["t1"] }]], "context rides on both presses");
  // The computed property computes, and every function takes the arguments it is said to.
  const computed = compileSurface({ surface: "bake", components: [{ id: "root", component: "Text", text: SHOW_UI_EXAMPLES.computed }], data: { n: 3 } }, undefined);
  assert.ok(computed.ok, computed.ok ? "" : computed.reason);
  const processor = new MessageProcessor([showUiCatalog()], undefined, { validationConfig: STRICT_VALIDATION });
  processor.processMessages(computed.full as never);
  const context = new DataContext(processor.getSurface("bake")!, "/");
  assert.equal(context.resolveDynamicValue(SHOW_UI_EXAMPLES.computed), "120 g");
  const argument: Record<string, unknown> = { values: [true, false], currency: "USD", format: "yyyy", other: "items", one: "item" };
  const value: Record<string, unknown> = { not: true, formatString: "x", formatDate: "2026-12-24" };
  // A property is refused a function that gives something else, so each is put where its kind belongs.
  const place: Record<string, (call: unknown) => ReturnType<typeof draw>> = {
    string: call => draw("Text", { text: call }), number: call => draw("Slider", { max: 9, value: call }), boolean: call => draw("CheckBox", { label: "x", value: call }),
  };
  for (const { name, takes, gives } of functions) {
    for (const wanted of [takes, takes.filter(take => !take.optional)]) {
      const args = Object.fromEntries(wanted.map(take => [take.name, take.name === "value" ? value[name] ?? 2 : argument[take.name] ?? 2]));
      const call = { call: name, args };
      const drawn = place[gives]!(call);
      assert.ok(drawn.ok, `${JSON.stringify(call)}: ${drawn.ok ? "" : drawn.reason}`);
      assert.equal(typeof context.resolveDynamicValue(call), gives, JSON.stringify(call));
    }
  }
});

test("every argument the tool describes reaches the host, and `data` or `patch` alone moves a card on the page and in a chat", async () => {
  const seen: Record<string, unknown>[] = [];
  let record: SurfaceRecord | undefined;
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } }, conversation: "main", registry: {}, bus: {},
    showUI: async (input: Record<string, unknown> & { surface: string }) => {
      seen.push(input);
      const compiled = compileSurface(input, record);
      if (!compiled.ok) return { error: compiled.reason };
      record = { agentId: "a1", agentName: "Ada", conversation: "main", surfaceId: input.surface, messages: compiled.full, at: "t" };
      return { where: "in the app" };
    },
  } as unknown as Parameters<typeof dispatchTool>[2];
  const call = async (input: Record<string, unknown>) => { const outcome = await dispatchTool("ShowUI", input, context); assert.ok(!outcome.isError, outcome.text); };
  const inChat = () => surfaceCard({ surfaceId: "p", agentName: "Ada", messages: record!.messages }).lines;
  const step = (label: string, status: string) => ({ label, status });
  await call({ surface: "p", title: "Deploy", components: [{ id: "root", component: "Progress", steps: { path: "/steps" } }], data: { steps: [step("build", "done"), step("test", "doing"), step("docs", "skipped")] } });
  assert.deepEqual(inChat(), ["**1/3**", "[x] build", "[~] test", "[-] docs"]);
  await call({ surface: "p", patch: SHOW_UI_EXAMPLES.patch });
  assert.deepEqual(inChat(), ["**2/3**", "[x] build", "[x] test", "[-] docs"]);
  await call({ surface: "p", data: { steps: [step("build", "done"), step("test", "failed")] } });
  assert.deepEqual(inChat(), ["**1/2**", "[x] build", "[!] test"]);
  // A key with a slash in it is one key, on the page and in a chat; the root is `data`'s to replace, since a person's entries hang from it too.
  await call({ surface: "p", components: [{ id: "root", component: "Text", text: { path: "/a~1b" } }], data: { "a/b": "old" } });
  await call({ surface: "p", patch: [{ path: "/a~1b", value: "new" }] });
  assert.deepEqual(inChat(), ["new"]);
  const whole = await dispatchTool("ShowUI", { surface: "p", patch: [{ path: "/", value: {} }] }, context);
  assert.ok(whole.isError && /pass `data`/.test(whole.text), whole.text);
  await call({ surface: "p", close: true });
  assert.ok(text.includes(LANG_CARD));
  const drawn = await dispatchTool("ShowUI", { surface: "p", lang: LANG_CARD }, { ...context, personCanAnswer: true });
  assert.ok(!drawn.isError, drawn.text);
  const choices = surfaceCard({ surfaceId: "p", agentName: "Ada", messages: record!.messages });
  assert.deepEqual(choices.buttons.map(button => [button.label, button.name]), [["Red", "red"], ["Blue", "blue"]]);
  assert.ok(!("lang" in seen.at(-1)!));
  const passed = new Set(seen.flatMap(input => Object.keys(input)));
  for (const argument of Object.keys(showUiTool().input_schema.properties as object)) {
    // lang is consumed at the conversion boundary verified above.
    if (argument !== "lang") assert.ok(passed.has(argument), `the tool describes \`${argument}\` and drops it`);
  }
});
