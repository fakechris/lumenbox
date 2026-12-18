/**
 * Telegram, over long polling.
 *
 * Polling rather than a webhook because this product runs on somebody's machine
 * behind NAT: `getUpdates` with a long timeout is the documented way to receive
 * messages with no public URL, no TLS certificate and no inbound port. One request
 * parked for 50 seconds costs nothing and delivers messages the moment they arrive.
 *
 * The identity the allow list matches is the *chat* id — a person's DM and a group
 * are different grants, which is what an owner actually wants to decide.
 */

import type { ChannelAdapter, InboundMessage } from "./manager.ts";
import { socketLine, type SocketLine } from "./status-line.ts";

const API = "https://api.telegram.org";
/** Telegram truncates at 4096; splitting on our side keeps long reports readable. */
const CHUNK = 3900;

export interface Update {
  update_id: number;
  message?: {
    message_id?: number;
    text?: string;
    chat: { id: number; type?: string };
    from?: { first_name?: string; username?: string };
    reply_to_message?: { from?: { id: number } };
    entities?: { type: string; offset: number; length: number; user?: { id: number } }[];
  };
}

export class TelegramChannel implements ChannelAdapter {
  readonly name = "telegram";
  private stopped = false;
  private bot?: { id?: number; username?: string };
  private offset = 0;
  /** Since when polling has been failing and what the first failure said; undefined while the last poll answered. */
  private failing: { since: number; why: string } | undefined;

  constructor(
    private readonly token: string,
    private readonly log: (line: string) => void
  ) {}

  async start(
    onMessage: (message: InboundMessage) => Promise<string | undefined>
  ): Promise<void> {
    // One real call before claiming to run, so a bad token is a startup error with
    // Telegram's own words, not an eternal silent retry.
    const me = await this.call("getMe", {});
    this.bot = me as { id?: number; username?: string };
    const username = this.bot.username ?? "bot";
    this.log(`channel telegram: @${username}`);
    void this.loop(onMessage);
  }

  stop(): void {
    this.stopped = true;
  }

  /**
   * Says so while polling fails and is being retried (INV-2856), so the channel list does not show
   * connected over a network that is down. Nothing while polls answer: the list keeps its plain word.
   */
  socketStatus(): SocketLine | undefined {
    return this.failing === undefined ? undefined : socketLine("lost", this.failing.since, this.failing.why);
  }

  /** Undefined: this wire answers nothing a reply to the push could be keyed on. */
  async send(identity: string, text: string): Promise<string | undefined> {
    const chatId = Number(identity.split(":")[1]);
    if (!Number.isFinite(chatId)) return undefined;
    await this.reply(chatId, text);
    return undefined;
  }

  private async loop(
    onMessage: (message: InboundMessage) => Promise<string | undefined>
  ): Promise<void> {
    while (!this.stopped) {
      try {
        const updates = (await this.call("getUpdates", {
          timeout: 50,
          offset: this.offset,
          allowed_updates: ["message"],
        })) as Update[];
        this.failing = undefined;
        for (const update of updates) {
          this.offset = Math.max(this.offset, update.update_id + 1);
          const inbound = this.inboundOf(update);
          if (inbound === undefined) continue;
          const chatId = update.message!.chat.id;
          // Not awaited: a turn can run for minutes, and polling must not stop
          // receiving while one runs. Ordering per chat is the bus's job.
          void onMessage(inbound)
            .then(reply => (reply ? this.reply(chatId, reply) : undefined))
            .catch((error: unknown) => {
              const detail = error instanceof Error ? error.message : String(error);
              this.log(`channel telegram: reply failed (${detail})`);
            });
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        this.failing ??= { since: Date.now(), why: detail };
        this.log(`channel telegram: ${detail}; retrying in 5s`);
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  }

  /**
   * The inbound seam (contract.ts, INV-129): one update to one message, or nothing for
   * an update this door does not handle. Telegram delivers each update once by offset,
   * so there is no redelivery to dedupe; the chat is the identity and the conversation.
   */
  inboundOf(update: Update): InboundMessage | undefined {
    const text = update.message?.text;
    if (text === undefined || update.message === undefined) {
      if (update.message !== undefined) this.log(`channel telegram: dropped update ${update.update_id} — no text`);
      return undefined;
    }
    const chatId = update.message.chat.id;
    const from = update.message.from;
    const bot = this.bot;
    // Only a provider mention entity or reply to our own id is evidence. A
    // display name, sender label or bare occurrence in a sentence is not.
    const addressed = (bot?.id !== undefined && update.message.reply_to_message?.from?.id === bot.id) ||
      update.message.entities?.some(entity =>
        (entity.type === "text_mention" && bot?.id !== undefined && entity.user?.id === bot.id) ||
        (entity.type === "mention" && !!bot?.username && text.slice(entity.offset, entity.offset + entity.length).toLowerCase() === "@" + bot.username.toLowerCase()));

    return {
      roomKey: "telegram:" + chatId,
      identity: `telegram:${chatId}`,
      ...(update.message.chat.type === "private" ? { privateChat: true } : addressed ? { addressed: true } : {}),
      senderLabel: from?.username ?? from?.first_name ?? String(chatId),
      text,
      ...(update.message.message_id !== undefined ? { messageId: String(update.message.message_id) } : {}),
    };
  }

  private async reply(chatId: number, text: string): Promise<void> {
    for (let at = 0; at < text.length; at += CHUNK) {
      await this.call("sendMessage", { chat_id: chatId, text: text.slice(at, at + CHUNK) });
    }
  }

  private async call(method: string, body: object): Promise<unknown> {
    const response = await fetch(`${API}/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const parsed = (await response.json()) as { ok: boolean; result?: unknown; description?: string };
    if (!parsed.ok) throw new Error(`telegram ${method}: ${parsed.description ?? response.status}`);
    return parsed.result;
  }
}
