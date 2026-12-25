/**
 * A diagram on its way to a chat (host/diagram.ts): Feishu, DingTalk and Telegram draw no SVG, and its source there
 * is forty lines of coordinates. So a chat is sent what the drawing says it is — its title and description — and
 * where to see it. The conversation itself keeps the drawing: that is what LumenBox's own page shows.
 */
import { withoutDrawings } from "../host/diagram.ts";
import { DEFAULT_LOCALE } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import type { ChannelAdapter, InboundMessage } from "./manager.ts";
import { recording, type SentLedger } from "./sent-ledger.ts";

/** A message as a chat that cannot draw is sent it. */
export function spoken(text: string): string {
  return withoutDrawings(text, (title, desc) => tr("chat.diagram", DEFAULT_LOCALE, { words: [title, desc].filter(Boolean).join(" — ") || tr("ui.next.diagram.unnamed") }));
}

/**
 * A door as the manager sends through it: a line in the ledger for each thing sent, where one is kept, and diagrams
 * said in words. The ledger is on the outside, so it holds the reply as it was written: a thread matches the two
 * by their words (web/sent-in-thread.ts).
 */
export function outgoing(adapter: ChannelAdapter, ledger?: SentLedger): ChannelAdapter {
  const door = new Proxy(adapter, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function") return value;
      // What the handler returns, the door sends itself, from inside.
      if (property === "start") return (onMessage: (message: InboundMessage) => Promise<string | undefined>) => target.start(async message => {
        const line = await onMessage(message);
        return line === undefined ? undefined : spoken(line);
      });
      if (property !== "send" && property !== "sendToChat") return value.bind(target);
      return (to: string, text: string, ...rest: unknown[]) => (value as (...all: unknown[]) => unknown).call(target, to, spoken(text), ...rest);
    },
  });
  return ledger === undefined ? door : recording(door, ledger);
}
