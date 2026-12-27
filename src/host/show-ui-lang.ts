/** A small, static OpenUI Lang input for ShowUI. No runtime, tool provider or second surface store. */
import type Anthropic from "@anthropic-ai/sdk";
import { isElementNode, parse } from "@openuidev/lang-core";
import { SHOW_UI_MAX_COMPONENTS, SHOW_UI_ROOT } from "./show-ui.ts";

type Input = Record<string, unknown>;
const signatures = {
  Column: ["children"], Row: ["children"], Text: ["text"], Button: ["child", "event"],
  Table: ["path"], FilePreview: ["path"],
};
const catalog = new Map(Object.entries(signatures).map(([name, args]) =>
  [name, { params: args.map(key => ({ name: key, required: true })) }]));

export const LANG_CARD = 'root = Column([t, go])\nt = Text("Ready?")\ngo = Button(gol, "go")\ngol = Text("Go")';

// The upstream parser recovers partial programs and expands references. Bound the graph BEFORE
// expanding it: one assignment per line, one parent per child, no inline calls or expressions.
function checkSource(source: string): number {
  const lines = source.trim().split(/\r?\n/).filter(line => line.trim());
  if (!lines.length || lines.length > SHOW_UI_MAX_COMPONENTS) throw new Error(`Expected 1–${SHOW_UI_MAX_COMPONENTS} statements.`);
  const ids = new Set<string>(), children = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const shape = line.replace(/"(?:[^"\\\r\n]|\\.)*"/g, literal => {
      JSON.parse(literal);
      return '""';
    });
    const parts = /^\s*([a-z]\w*)\s*=\s*([A-Z]\w*)\s*\(([^()]*)\)\s*$/.exec(shape);
    const id = parts?.[1], name = parts?.[2], args = parts?.[3]?.trim() ?? "";
    const invalid = () => new Error(`Invalid statement ${index + 1}. Use one named component per line.`);
    if (!id || !name || !catalog.has(name) || ids.has(id)) throw invalid();
    ids.add(id);
    let refs: string[] = [];
    if (name === "Column" || name === "Row") {
      if (!args.startsWith("[") || !args.endsWith("]")) throw invalid();
      refs = args.slice(1, -1).split(",");
    } else if (name === "Button") {
      const button = /^([a-z]\w*)\s*,\s*""$/.exec(args);
      if (!button?.[1]) throw invalid();
      refs = [button[1]];
    } else if (args !== '""') throw invalid();
    for (const ref of refs) {
      const child = ref.trim();
      if (!/^[a-z]\w*$/.test(child) || child === SHOW_UI_ROOT || children.has(child)) throw invalid();
      children.add(child);
    }
  }
  if (!ids.has(SHOW_UI_ROOT) || ids.size !== children.size + 1 || [...children].some(id => !ids.has(id))) throw new Error("Use root and connect every child exactly once.");
  return ids.size;
}

function components(source: string): Input[] {
  const count = checkSource(source);
  const { root, meta, queryStatements, mutationStatements, stateDeclarations } = parse(source, catalog);
  if (!root || root.statementId !== SHOW_UI_ROOT || meta.errors.length || meta.incomplete || meta.orphaned.length || meta.unresolved.length ||
    meta.statementCount !== count || queryStatements.length || mutationStatements.length || Object.keys(stateDeclarations).length) {
    throw new Error("Expected a complete static card rooted at root.");
  }
  const result: Input[] = [];
  function visit(node: unknown): string {
    if (!isElementNode(node) || !node.statementId || node.partial || node.hasDynamicProps || result.length >= count) throw new Error("Invalid component reference.");
    const { statementId: id, typeName: component, props } = node;
    const item: Input = { id, component };
    result.push(item);
    switch (component) {
      case "Row":
      case "Column":
        if (!Array.isArray(props.children)) throw new Error("Expected child IDs.");
        item.children = props.children.map(visit);
        break;
      case "Button":
        if (typeof props.event !== "string" || !props.event.trim()) throw new Error("Expected a button event name.");
        item.child = visit(props.child);
        item.action = { event: { name: props.event } };
        break;
      case "Table":
        if (typeof props.path !== "string" || !props.path.startsWith("/")) throw new Error('Bind Table to data, e.g. Table("/rows").');
        item.rows = { path: props.path };
        break;
      case "Text": item.text = props.text; break;
      case "FilePreview": item.path = props.path; break;
      default: throw new Error("Unknown component.");
    }
    return id;
  }
  visit(root);
  if (result.length !== count) throw new Error("Unreachable component.");
  return result;
}

export function expandShowUi(input: Input): { input: Input } | { error: string } {
  if (input?.lang === undefined) return { input };
  const { lang, ...rest } = input;
  if (typeof lang !== "string" || rest.components !== undefined || rest.close !== undefined || rest.patch !== undefined) {
    return { error: "Use lang as a string with optional data, separate from components, patch or close." };
  }
  try {
    return { input: { ...rest, components: components(lang) } };
  } catch (error) {
    return { error: `Invalid ShowUI lang. ${error instanceof Error ? error.message : "Cannot parse card."} Correct it or use components.` };
  }
}

// Keep the provider echo untouched. The transcript and dispatcher get the same expanded block.
// An invalid call stays intact so dispatch can return a tool error and the model can repair it.
export function expandCardBlock(block: Anthropic.ContentBlock): Anthropic.ContentBlock {
  if (block.type !== "tool_use" || block.name !== "ShowUI") return block;
  if ((block.input as Input | null)?.lang === undefined) return block;
  const result = expandShowUi(block.input as Input);
  return "error" in result ? block : { ...block, input: result.input };
}
