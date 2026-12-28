/**
 * A ShowUI card as a chat can carry it (docs/79 §3): the same A2UI messages the page
 * renders, read into lines of text and a row of buttons. Feishu draws the lines and the
 * buttons; a wire with no cards gets the lines and, for each button, the words to type.
 *
 * Nothing here is a renderer. Layout components are walked in order and flattened,
 * because a chat card is a column whatever the agent drew; a Button or a ChoicePicker
 * option becomes a press that speaks the same action line the page would send.
 */

import { DataModel } from "@a2ui/web_core/v0_9";
import { cardWord } from "../i18n/ui-card-words.ts";
import { type A2uiMessage, actionText, tableColumns } from "../host/show-ui-catalog.ts";

export const CHAT_CARD_BUTTONS = 6;

export interface SurfaceButton {
  label: string;
  /** The event name the agent wrote, or `choose` for a ChoicePicker option. */
  name: string;
  context?: Record<string, unknown>;
}

export interface SurfaceCardState {
  surfaceId: string;
  /** Which drawing of the card this is: its buttons carry it back, so a press on an older one is told apart. */
  draw?: string;
  agentName: string;
  title?: string;
  /** The card's text, one line per component, in document order. */
  lines: string[];
  needsForm?: true;
  buttons: SurfaceButton[];
}

type Component = Record<string, unknown>;

/** The components and data a message list leaves on the surface, in document order from `root`. */
function componentsOf(messages: readonly A2uiMessage[]): { byId: Map<string, Component>; data: Record<string, unknown> } {
  const byId = new Map<string, Component>();
  // The page's own data model, so an edit by path (a `patch`, or new `data` on a card already shown) reads here as it does there.
  let data = new DataModel();
  for (const message of messages) {
    if ("updateComponents" in message) {
      for (const component of message.updateComponents.components) {
        if (typeof component.id === "string") byId.set(component.id, component);
      }
    } else if ("updateDataModel" in message) {
      data.set(message.updateDataModel.path, message.updateDataModel.value, true); // v0.9 keeps a null; no value removes
    } else if ("deleteSurface" in message) {
      byId.clear();
      data = new DataModel();
    }
  }
  const root = data.get<unknown>("/");
  return { byId, data: root !== null && typeof root === "object" ? root as Record<string, unknown> : {} };
}

/** A literal, or a `{path}` binding read from the data model; a function call reads as nothing. */
function resolve(value: unknown, data: Record<string, unknown>): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (typeof record.path === "string") {
    const parts = record.path.split("/").filter(part => part !== "").map(part => part.replace(/~1/g, "/").replace(/~0/g, "~")); // as the data model writes them
    let cursor: unknown = data;
    for (const part of parts) {
      if (cursor === null || typeof cursor !== "object") return undefined;
      cursor = (cursor as Record<string, unknown>)[part];
    }
    return cursor;
  }
  return undefined;
}

function text(value: unknown, data: Record<string, unknown>): string {
  const resolved = resolve(value, data);
  if (resolved === undefined || resolved === null) return "";
  return Array.isArray(resolved) ? resolved.map(String).join(", ") : String(resolved);
}

/** A table in a document must survive delimiters and embedded line breaks in its data. */
function markdownTable(header: string[], rows: string[][]): string[] {
  const line = (cells: string[]) => "| " + cells.map(cell => cell.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r\n?|\n/g, "<br>")).join(" | ") + " |";
  return header.length ? ["", line(header), line(header.map(() => "---")), ...rows.map(line), ""] : [];
}

/** Reads the surface into lines and buttons. Unknown components are skipped, not drawn wrong. */
export function surfaceCard(input: { surfaceId: string; draw?: string; agentName: string; title?: string; messages: readonly A2uiMessage[] }, archive?: "en" | "zh"): SurfaceCardState {
  const { byId, data } = componentsOf(input.messages);
  // A chat has no page language: a card written in Chinese gets Chinese buttons where the agent named none (INV-3360).
  const english = archive ? archive === "en" : !/[\u3400-\u9fff]/.test(JSON.stringify(input.messages) + (input.title ?? ""));
  const lines: string[] = [];
  let needsForm = false;
  const buttons: SurfaceButton[] = [];
  const seen = new Set<string>();
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const component = byId.get(id);
    if (component === undefined) return;
    // Only layout walks into its children: a Button's child is its label, drawn with the button.
    const layout = component.component === "Row" || component.component === "Column" || component.component === "List" || component.component === "Card";
    // Tabs and a Modal are layout too: a chat shows every tab in turn, and a modal's content inline.
    const tabChildren = component.component === "Tabs" && Array.isArray(component.tabs) ? (component.tabs as Record<string, unknown>[]).map(tab => tab.child) : undefined;
    const modalChildren = component.component === "Modal" ? [component.trigger, component.content] : undefined;
    const children = (layout ? component.children ?? (typeof component.child === "string" ? [component.child] : []) : tabChildren ?? modalChildren ?? []) as unknown;
    switch (component.component) {
      case "Text": {
        const content = text(component.text, data);
        if (content === "") break;
        const variant = String(component.variant ?? "body");
        lines.push(variant.startsWith("h") ? `**${content}**` : content);
        break;
      }
      case "Divider":
        lines.push("---");
        break;
      case "Button": {
        const label = typeof component.child === "string" ? text(byId.get(component.child)?.text, data) : "";
        const event = ((component.action as Record<string, unknown> | undefined)?.event ?? undefined) as Record<string, unknown> | undefined;
        if (event !== undefined && typeof event.name === "string") {
          const context: Record<string, unknown> = {};
          for (const [key, value] of Object.entries((event.context as Record<string, unknown> | undefined) ?? {})) {
            const resolved = resolve(value, data);
            if (resolved !== undefined) context[key] = resolved;
          }
          buttons.push({ label: label || (english ? "Button" : "按钮"), name: event.name, ...(Object.keys(context).length > 0 ? { context } : {}) });
        }
        break;
      }
      case "ChoicePicker": {
        const label = text(component.label, data);
        if (label !== "") lines.push(label);
        const options = Array.isArray(component.options) ? component.options : [];
        for (const option of options as Record<string, unknown>[]) {
          const optionLabel = text(option.label, data);
          const value = typeof option.value === "string" ? option.value : optionLabel;
          if (optionLabel === "") continue;
          buttons.push({ label: optionLabel, name: "choose", context: { [id]: [value] } });
        }
        break;
      }
      case "Table": {
        // A chat gets the heading and the first rows as words; sorting and selection are the page's.
        const rows = resolve(component.rows, data);
        const list = Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
        const columns = tableColumns(component.columns, list);
        if (archive) {
          const rows = list.map(row => columns.map(column => text(row?.[column.key], data)));
          for (const line of markdownTable(columns.map(column => column.label), rows)) lines.push(line);
        } else {
          if (columns.length > 0) lines.push(columns.map(column => `**${column.label}**`).join(" | "));
          for (const row of list.slice(0, 8)) lines.push(columns.map(column => text(row?.[column.key], data)).join(" | "));
          if (list.length > 8) lines.push(`… ${list.length - 8} more rows in the app`);
        }
        const caption = text(component.caption, data);
        if (caption !== "") lines.push(caption);
        break;
      }
      case "TaskProgress":
        lines.push(english ? "Live task progress is available in the app." : "实时任务进度请在应用中查看。");
        break;
      case "Progress": {
        const steps = resolve(component.steps, data);
        const list = Array.isArray(steps) ? (steps as Record<string, unknown>[]) : [];
        const done = list.filter(step => step?.status === "done").length;
        const title = text(component.title, data);
        const value = resolve(component.value, data);
        const head = [title, list.length > 0 ? `${done}/${list.length}` : typeof value === "number" ? `${Math.round(value)}%` : ""].filter(part => part !== "").join(" ");
        if (head !== "") lines.push(`**${head}**`);
        for (const step of list) {
          const mark = step?.status === "done" ? "[x]" : step?.status === "doing" ? "[~]" : step?.status === "failed" ? "[!]" : step?.status === "skipped" ? "[-]" : "[ ]";
          lines.push(`${archive ? "- " : ""}${mark} ${text(step?.label, data)}`);
        }
        const label = text(component.label, data);
        if (label !== "") lines.push(label);
        break;
      }
      case "Markdown": {
        const content = text(component.text, data);
        if (archive) lines.push(content);
        else for (const line of content.split("\n").slice(0, 12)) lines.push(line);
        break;
      }
      case "Code": {
        const content = text(component.text, data);
        const title = text(component.title, data);
        if (title !== "") lines.push(`**${title}**`);
        if (archive) {
          let ticks = 3;
          for (const match of content.matchAll(/`+/g)) ticks = Math.max(ticks, match[0].length + 1);
          const fence = "`".repeat(ticks);
          lines.push(fence, content, fence);
          break;
        }
        const body = content.split("\n");
        lines.push("```", ...body.slice(0, 12), ...(body.length > 12 ? [`… ${body.length - 12} more lines in the app`] : []), "```");
        break;
      }
      case "Approve": {
        const title = text(component.title, data);
        const detail = text(component.detail, data);
        if (title !== "") lines.push(`**${title}**`);
        if (detail !== "") lines.push(detail);
        for (const [field, fallback] of [["onApprove", "approve"], ["onReject", "reject"]] as const) {
          const event = ((component[field] as Record<string, unknown> | undefined)?.event ?? undefined) as Record<string, unknown> | undefined;
          const name = typeof event?.name === "string" ? event.name : fallback;
          const context: Record<string, unknown> = {};
          for (const [key, value] of Object.entries((event?.context as Record<string, unknown> | undefined) ?? {})) { const resolved = resolve(value, data); if (resolved !== undefined) context[key] = resolved; }
          const named = text(component[field === "onApprove" ? "approveLabel" : "rejectLabel"], data);
          const label = named || cardWord(field === "onApprove" ? "ui.card.allow" : "ui.card.reject", english);
          buttons.push({ label, name, ...(Object.keys(context).length > 0 ? { context } : {}) });
        }
        break;
      }
      case "Chart": {
        const title = text(component.title, data);
        const points = resolve(component.points, data);
        const list = Array.isArray(points) ? (points as Record<string, unknown>[]) : [];
        const unit = typeof component.unit === "string" ? component.unit : "";
        if (title !== "") lines.push(`**${title}**`);
        if (archive) {
          const columns = english ? ["Label", "Value"] : ["项目", "数值"];
          for (const line of markdownTable(columns, list.map(point => [text(point?.label, data), text(point?.value, data) + unit]))) lines.push(line);
        } else if (list.length > 0) lines.push(list.slice(0, 12).map(point => `${text(point?.label, data)} ${text(point?.value, data)}${unit}`).join(" · "));
        break;
      }
      case "FilePreview": {
        const title = text(component.title, data);
        const path = String(component.path ?? "");
        if (archive) lines.push((title || (english ? "File" : "文件")) + " · " + path.split("/").pop());
        else lines.push(`${title !== "" ? `${title}: ` : ""}${path}（在应用里打开）`);
        break;
      }
      case "Badge": {
        const label = text(component.text, data);
        if (label !== "") lines.push(`[${label}]`);
        break;
      }
      case "KeyValue": {
        const items = resolve(component.items, data);
        for (const item of (Array.isArray(items) ? items : []) as Record<string, unknown>[]) lines.push(`${text(item?.key, data)}：${text(item?.value, data)}`);
        break;
      }
      case "Stat": {
        const unit = typeof component.unit === "string" ? component.unit : "";
        const delta = text(component.delta, data);
        lines.push(`${text(component.label, data)}：**${text(component.value, data)}${unit}**${delta !== "" ? ` (${delta})` : ""}`);
        break;
      }
      case "Callout": {
        const title = text(component.title, data);
        const body = text(component.text, data);
        lines.push(`> ${title !== "" ? `**${title}** ` : ""}${body.split("\n").join(" ")}`);
        break;
      }
      case "Link": {
        const to = String(component.to ?? "");
        const label = text(component.text, data);
        lines.push(label === "" ? to : `${label} → ${to}`);
        break;
      }
      case "Slider":
      case "DateTimeInput":
      case "TextField": {
        const label = text(component.label, data) || "…";
        needsForm = true;
        const hint = archive ? (english ? "input omitted" : "未导出输入内容") : (english ? "Fill in the app" : "在应用里填写");
        lines.push(english ? `${label}: ${hint}` : `${label}：${hint}`);
        break;
      }
      case "CheckBox": {
        needsForm = true;
        const label = text(component.label, data);
        const checked = resolve(component.value, data) === true;
        lines.push(`${archive ? "- " : ""}${checked ? "[x]" : "[ ]"} ${label}`);
        break;
      }
      default:
        break;
    }
    if (Array.isArray(children)) for (const child of children) if (typeof child === "string") walk(child);
  };
  walk("root");
  return { surfaceId: input.surfaceId, ...(input.draw !== undefined ? { draw: input.draw } : {}), agentName: input.agentName,
    ...(input.title !== undefined ? { title: input.title } : {}), lines, buttons, ...(needsForm ? { needsForm: true } : {}) };
}

/** The press a button makes, as the line the agent receives. */
export function buttonText(card: SurfaceCardState, button: SurfaceButton): string {
  return actionText({ name: button.name, surfaceId: card.surfaceId, ...(button.context !== undefined ? { context: button.context } : {}) });
}

/** The recipient sees labels and a reference, never event names, context or a command to approve work. */
export function surfaceText(card: SurfaceCardState, code?: string): string {
  const lines = card.title ? [`**${card.title}**`] : [];
  for (const line of card.lines) lines.push(line);
  if (card.buttons.length) {
    const english = !/[\u3400-\u9fff]/.test(lines.join("") + card.buttons.map(button => button.label).join(""));
    lines.push("", ...card.buttons.map((button, i) => `${i + 1}. ${button.label}`));
    if (code && !card.needsForm) lines.push("", english ? `Reply with #pick-${code} and the option number, e.g. #pick-${code} 1` : `回复 #pick-${code} 加选项序号，例如 #pick-${code} 1`);
    else lines.push("", english ? "Open the card in the app to respond." : "请在应用里打开卡片操作。");
  }
  return lines.join("\n").trim();
}
