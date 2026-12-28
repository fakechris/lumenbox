/** Build the readable part of a conversation from the host's accepted draws. No DOM, local drafts or action payloads. */
import { isDeepStrictEqual } from "node:util";
import { surfaceCard, type SurfaceCardState } from "../channels/surface-card.ts";
import { DataContext, MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core/v0_9";
import type { SurfaceDraw } from "../host/show-ui-catalog.ts";
import { parseActionText, showUiCatalog } from "../host/show-ui.ts";
import type { DisplayEntry } from "./transcript.ts";

type Row = { kind: "text"; role: "user" | "assistant"; text: string; at?: string };

/** Use the same restricted catalog as the page. Resolve only displayed properties, never execute an action. */
function snapshot(draw: SurfaceDraw, locale: "zh" | "en"): SurfaceCardState {
  const processor = new MessageProcessor([showUiCatalog()], undefined, { validationConfig: STRICT_VALIDATION });
  try {
    processor.processMessages(draw.messages as never);
    const context = new DataContext(processor.getSurface(draw.surfaceId)!, "/");
    const messages = draw.messages.map(message => {
      if (!("updateComponents" in message)) return message;
      const components = message.updateComponents.components.map(component => {
        const copy = { ...component };
        for (const key of ["text", "label", "title", "detail", "delta", "caption", "value"]) {
          const prop = copy[key];
          if (prop && typeof prop === "object" && "call" in prop) copy[key] = context.resolveDynamicValue(prop as never);
        }
        return copy;
      });
      return { ...message, updateComponents: { ...message.updateComponents, components } };
    });
    return surfaceCard({ ...draw, messages, agentName: "" }, locale);
  } catch {
    // One unsupported legacy card must not hide the rest of the conversation or expose its raw arguments.
    return { surfaceId: draw.surfaceId, lines: [locale === "zh" ? "此卡片无法导出。" : "This card could not be exported."], buttons: [], agentName: "" };
  } finally {
    processor.dispose();
  }
}

function buttonLabel(card: SurfaceCardState, action: NonNullable<ReturnType<typeof parseActionText>>) {
  const matches = card.buttons.filter(button => button.name === action.name);
  if (matches.length === 1) return matches[0]!.label;
  const exact = matches.filter(button => isDeepStrictEqual(button.context ?? {}, action.context ?? {}));
  return exact.length === 1 ? exact[0]!.label : undefined;
}

export function markdownEntries(entries: readonly DisplayEntry[], history: boolean, locale: "zh" | "en", redact: (text: string) => string): Row[] {
  const en = locale === "en";
  const rows: Row[] = [], superseded = new Set<Row>();
  const current = new Map<string, { card: SurfaceCardState; row: Row; press?: Row }>();
  for (const entry of entries) {
    if (entry.background || (entry.kind !== "tools" && entry.kind !== "text")) continue;
    const add = (role: Row["role"], text: string) => {
      const row: Row = { kind: "text", role, text, at: entry.at };
      rows.push(row);
      return row;
    };
    if (entry.kind === "text") {
      if (entry.aside || !entry.text.trim()) continue;
      const action = entry.role === "user" && parseActionText(entry.text);
      if (!action) {
        if (!/^\s*\[Action "/.test(entry.text)) add(entry.role, entry.text);
        continue;
      }
      // A recorded press tells us what the person sent, never whether the underlying operation succeeded.
      const step = current.get(action.surfaceId);
      const label = step && buttonLabel(step.card, action);
      const row = add("user", label ? (en ? "Pressed: " : "点击了：") + label : (en ? "Card interaction" : "卡片操作"));
      if (step) {
        if (step.press) superseded.add(step.press);
        step.press = row;
      }
      continue;
    }
    for (const tool of entry.tools) {
      const draw = tool.surface;
      if (!draw || tool.isError) continue;
      const prior = current.get(draw.surfaceId);
      if (draw.close) {
        if (prior) {
          add("assistant", (prior.card.title || (en ? "Card" : "卡片")) + (en ? " · Closed" : " · 已关闭"));
          current.delete(draw.surfaceId);
        }
        continue;
      }
      const card = snapshot(draw, locale);
      const body = card.title ? ["### " + card.title, ""] : [];
      for (const line of card.lines) body.push(line);
      if (card.buttons.length) body.push("", en ? "Options" : "可选操作", "", ...card.buttons.map(button => "- " + button.label));
      if (prior) superseded.add(prior.row);
      const row = add("assistant", body.join("\n").trim() || (en ? "Interactive card" : "交互卡片"));
      current.set(draw.surfaceId, { card, row, press: prior?.press });
    }
  }
  return rows.filter(row => history || !superseded.has(row)).map(row => ({ ...row, text: redact(row.text) }));
}
