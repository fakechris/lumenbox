import { isLoopbackHost } from "../egress/loopback.ts";
import { classifyAddress } from "../egress/address.ts";
import { runtimeText, type RuntimeNotice } from "./runtime-notice.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChannelManager } from "../channels/manager.ts";
import { personChatKey } from "../channels/person-chat.ts";
import type { SpendNotice } from "../host/spend-limits.ts";
import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";

type Level = "all" | "limits" | "off";
type Recipient = { key: string; own: boolean; person: string; door: string; identity: string; type: string };
export type Delivery = { person: string; door: string; key: string; status: "pending" | "accepted" | "unknown" | "unavailable" | "filtered" | "combined" };
type Alert = { runtime?: RuntimeNotice; kind?: SpendNotice["kind"] | "join"; id: string; at: string; agentId?: string; turnId?: string; conversation?: string; runId?: string;
  zh: string; en: string; deliveries: Delivery[] };
type State = { latest?: Record<string, { event: RuntimeNotice; id: string }>; levels: Record<string, Level>; recent: Alert[] };
type Dependencies = {
  people(): { id: string; role: string; name: string; identities: readonly string[] }[];
  current(person: string, identity: string): boolean;
  type(door: string): string | undefined;
  incarnation(identity: string): number;
  adapter: ChannelManager["adapterFor"];
  locale(door: string): Locale;
  publicUrl(): string | undefined;
  turn(agentId: string, turnId: string): { at: string; conversation?: string; routineRunId?: string } | undefined;
  name(id: string): string;
  /** Whether this is an organisation: several Admins, each with alerts of their own, and the budgets in its console. */
  organisation(): boolean;
  log(line: string): void;
};

export function alertLink(base: string | undefined, id: string): string | undefined {
  return outsideLink(base, url => { url.searchParams.set("adminAlert", id); });
}

/** A page of this installation as somebody outside it opens it: undefined where its address is unset, or only reaches itself. */
export function outsideLink(base: string | undefined, to: (url: URL) => void): string | undefined {
  if (!base) return;
  try {
    const url = new URL(base);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (isLoopbackHost(host, { subdomains: true }) || classifyAddress(host) === "unspecified") return;
    url.hash = ""; url.search = ""; to(url);
    return url.href;
  } catch { return; }
}

/** Past this a send counts as not heard of: a vendor's connection can hang for hours, and others wait behind it. */
const SEND_WITHIN_MS = 20_000;

// Do not call the reply path. An identity's last conversation can be a room.
export async function privateNotice(adapter: ReturnType<Dependencies["adapter"]>, type: string, identity: string, text: string, within = SEND_WITHIN_MS): Promise<Delivery["status"]> {
  const chat = personChatKey(identity);
  if (!adapter || !chat || !identity.startsWith(adapter.name + ":") || identity.split(":").length !== 2) return "unavailable";
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"unknown">(done => { timer = setTimeout(() => done("unknown"), within); timer.unref(); });
  try {
    if ((type === "dingtalk" || type === "feishu") && adapter.sendToChat) return await Promise.race([adapter.sendToChat(chat, text).then(() => "accepted" as const), late]);
    if (type === "telegram" && /^[1-9]\d*$/.test(identity.split(":")[1] ?? "")) return await Promise.race([adapter.send(identity, text).then(() => "accepted" as const), late]);
    return "unavailable";
  } catch { return "unknown"; } finally { clearTimeout(timer); }
}

/** Where an Admin finds the recent alerts and the limits behind them, in the words the page has for it. */
function budgetsPlace(organisation: boolean, zh: boolean): string {
  const locale = zh ? "zh" : "en", tab = tr("ui.next.team.tab.limits", locale);
  return (organisation ? [tr("ui.org.console.everything", locale), tr("ui.org.console.panel.access", locale), tab]
    : [tr("ui.next.side.settings", locale), tr("ui.pane.team", locale), tab]).join(" → ");
}

function clean(text: string) {
  return text.replace(/[\r\n\t]+/g, " ").replace(/https?:\/\/\S+/gi, "…").slice(0, 100);
}

function describe(detail: SpendNotice, zh: boolean): string {
  if (detail.kind === "calls") return zh ? "本回合即将发起第 " + detail.calls + " 次模型调用，提醒线为 " + (detail.calls - 1) + " 次。"
    : "Starting model call " + detail.calls + " this turn. The warning threshold is " + (detail.calls - 1) + ".";
  const period = detail.kind === "day" ? (zh ? "今日累计" : "Today") : (zh ? "本回合" : "This turn");
  const parts = [];
  if (detail.amount >= detail.limit) parts.push((zh ? "计价金额 " : "priced spend ") + detail.amount.toFixed(2) + " / " + detail.limit);
  if (detail.tokens >= detail.tokenLimit) parts.push((zh ? "未定价折算 Token " : "unpriced token equivalents ") +
    detail.tokens.toLocaleString("en-US") + " / " + detail.tokenLimit.toLocaleString("en-US"));
  if (detail.reserved) parts.push((zh ? "含预留金额 " : "includes reserved spend ") + detail.reserved.toFixed(2));
  if (detail.model) parts.push((zh ? "触发本次提醒的模型 " : "Triggering model ") + clean(detail.model));
  return period + (zh ? "已达提醒线 · " : " reached threshold · ") + parts.join(" · ");
}

/** Bounded, admin-only evidence. Never save message bodies, credentials or individual chat addresses. */
export class AdminAlerts {
  private readonly path: string;
  private state: State = { levels: {}, recent: [] };
  private failed = false;

  constructor(home: string, privateDeps: Dependencies) {
    this.deps = privateDeps;
    this.path = join(home, "admin-alerts.json");
    if (existsSync(this.path)) {
      try {
        const state = JSON.parse(readFileSync(this.path, "utf8"));
        if (!state?.levels || !Array.isArray(state.recent)) throw Error();
        this.state = state;
        for (const item of this.state.recent) for (const d of item.deliveries) if (d.status === "pending") d.status = "unknown";
      } catch { this.failed = true; this.deps.log("Cannot read admin alert settings. Private spend notifications suspended."); }
    }
  }
  private readonly deps: Dependencies;

  private save() {
    const temp = this.path + "." + randomUUID();
    writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 });
    renameSync(temp, this.path);
  }

  /** Every private chat an Admin can be told in; `own` when it is the one whose sign-in `caller` is. A personal installation has one person. */
  private recipients(caller?: string): Recipient[] {
    const targets = new Map<string, Recipient>();
    for (const p of this.deps.people()) {
      if (p.role !== "admin") continue;
      const own = !this.deps.organisation() || (caller !== undefined && p.identities.includes(caller));
      for (const identity of p.identities) {
        const door = identity.split(":")[0] ?? "";
        if (!door || door === "web" || !this.deps.current(p.id, identity)) continue;
        const key = createHash("sha256").update(JSON.stringify([p.id, identity, this.deps.incarnation(identity)])).digest("hex");
        targets.set(key, { key, own, person: p.name, door, identity, type: this.deps.type(door) ?? "" });
      }
    }
    return [...targets.values()];
  }

  view() {
    if (this.failed) return { unavailable: true };
    return { recent: this.state.recent };
  }

  /** Which alerts the caller gets in each of their own private chats; undefined when the settings cannot be read. */
  own(caller: string | undefined) {
    if (this.failed) return undefined;
    return this.recipients(caller).filter(r => r.own).map(({ key, door, type }) => ({ key, door, type, level: this.state.levels[key] ?? "all" }));
  }

  /** A choice for one of the caller's own chats: nobody sets it for another Admin. */
  configure(caller: string | undefined, key: string, level: Level) {
    if (this.failed || !this.recipients(caller).some(r => r.own && r.key === key) || !["all", "limits", "off"].includes(level)) return false;
    const before = this.state.levels;
    this.state.levels = { ...before, [key]: level };
    try { this.save(); return true; } catch { this.state.levels = before; return false; }
  }

  notify(text: string) {
    for (const r of this.recipients()) {
      void privateNotice(this.deps.adapter(r.identity), r.type, r.identity, text).then(status => {
        if (status !== "accepted") this.deps.log("Admin private delivery " + r.door + " " + status);
      });
    }
  }

  loginLimit(door: string, seconds: number, reason?: string) {
    return this.deliver("", undefined, undefined, { door, seconds, reason });
  }

  /**
   * People who asked to join and wait for an Admin (join-notices.ts): one message to every Admin but those who turned
   * private messages off. An Admin who asked for budgets and security only is told too: somebody is waiting for an answer.
   * Resolves to what became of each, or undefined when this page's own record cannot be kept and nothing was sent.
   */
  async joins(text: Record<Locale, string>, link: string | undefined): Promise<Delivery["status"][] | undefined> {
    if (this.failed) return;
    const targets = this.recipients(), item: Alert = { id: randomUUID(), at: new Date().toISOString(), kind: "join", zh: text.zh, en: text.en,
      deliveries: targets.map(({ key, person, door }) => ({ key, person, door, status: this.state.levels[key] === "off" ? "filtered" : "pending" })) };
    const previous = this.state;
    this.state = { ...previous, recent: [item, ...previous.recent].slice(0, 100) };
    try { this.save(); } catch { this.state = previous; this.deps.log("Could not record a notice about requests to join. No message sent."); return; }
    await this.send(item, targets, link);
    return item.deliveries.map(delivery => delivery.status);
  }

  /** Every pending delivery of this notice, each in its door's language, and how it went written down as it comes in. */
  private async send(item: Alert, targets: readonly Recipient[], link: string | undefined): Promise<void> {
    await Promise.all(targets.map(async (target, i) => {
      const delivery = item.deliveries[i];
      if (delivery?.status !== "pending") return;
      const line = item[this.deps.locale(target.door)] + (link ? "\n" + link : "");
      delivery.status = await privateNotice(this.deps.adapter(target.identity), target.type, target.identity, line);
      this.persist();
    }));
  }

  private persist(): void { try { this.save(); } catch { this.deps.log("Could not save admin alert delivery state"); } }

  publish(text: string, agentId?: string, detail?: SpendNotice) {
    return this.deliver(text, agentId, detail);
  }

  runtime(agentId: string, event: RuntimeNotice) {
    if (this.failed) return;
    const last = this.state.latest?.["agent:" + agentId];
    if (last) {
      if (last.event.incident > event.incident) return;
      if (last.event.incident === event.incident) {
        if (last.event.phase === event.phase) {
          if (last.event.reason !== event.reason || last.event.observed !== event.observed) return;
          return this.state.recent.find(row => row.id === last.id);
        }
        if (last.event.phase === "recovered" || event.phase === "opened" || event.observed <= last.event.observed) return;
      } else if (event.incident <= last.event.observed) return;
    }
    const targets = this.recipients();
    if (!targets.some(t => (this.state.levels[t.key] ?? "all") === "all")) return;
    return this.deliver("", agentId, undefined, undefined, event);
  }

  private deliver(text: string, agentId?: string, detail?: SpendNotice, security?: { door: string; seconds: number; reason?: string }, runtime?: RuntimeNotice) {
    if (this.failed) return;
    const id = randomUUID(), at = new Date().toISOString();
    const turnId = detail?.turnId;
    let turn: ReturnType<Dependencies["turn"]>;
    try { if (agentId && turnId) turn = this.deps.turn(agentId, turnId); }
    catch { this.deps.log("Turn details unavailable for admin alert " + id); }
    const conversation = turn ? turn.conversation ?? "main" : undefined;
    const runId = turn?.routineRunId;
    const link = alertLink(this.deps.publicUrl(), id);
    const describeFor = (zh: boolean) => {
      if (runtime && agentId) return [clean(this.deps.name(agentId)), runtimeText(runtime, zh), id.slice(0, 8)].join("\n");
      if (security?.door === "pilot-api" || security?.door === "pilot-admission") return [
        zh ? "受控入口多次拒绝访问" : "Repeated access refusals on the pilot entrance",
        at.slice(0, 19).replace("T", " ") + " UTC · " + security.door,
        ...(security.door === "pilot-api" && security.reason && ["grant-expired", "grant-required", "grant-unknown", "grant-mismatch", "route-unavailable", "upgrade-refused"].includes(security.reason)
          ? [(zh ? "本次拒绝原因 " : "Trigger reason ") + security.reason,
            ...(security.reason === "grant-expired" ? [zh ? "授权已过期，请重新登录。" : "Grant expired. Sign in again."] : [])] : []),
        zh ? "请在登录审计中核对来源和拒绝原因。重复记录已合并，正常登录不受影响。" :
          "Check the sign-in audit for the source and reason. Duplicate entries are grouped. Normal sign-in remains available.",
        "sign-ins.jsonl · " + id.slice(0, 8),
      ].join("\n");
      if (security) return [
        zh ? "登录失败次数过多" : "Repeated sign-in failures",
        at.slice(0, 19).replace("T", " ") + " UTC · " + security.door,
        security.door === "all-codes" ?
          (zh ? "全站验证码尝试已达上限，预计 " + security.seconds + " 秒后可重试。请检查登录审计。" :
            "The installation-wide code limit was reached. Retry in " + security.seconds + "s. Check the sign-in audit.") :
        zh ? "已限制该来源或账号 " + security.seconds + " 秒。请核对登录审计中的来源和后续成功登录记录。" :
          "Sign-in from this source or account is limited for " + security.seconds + "s. Check the sign-in audit for the source and subsequent successful sign-ins.",
        "sign-ins.jsonl · " + id.slice(0, 8),
      ].join("\n");
      const source = conversation?.startsWith("routine/") ? (zh ? "自动任务 " : "Automation ") + clean(conversation.slice(8))
        : conversation === "main" ? (zh ? "主对话" : "Main conversation") : conversation ? (zh ? "其他会话" : "Other conversation") : "";
      const age = turn && Math.max(0, Math.floor((Date.parse(at) - Date.parse(turn.at)) / 1000));
      return [detail && agentId ? clean(this.deps.name(agentId)) + " · " + (zh ? "用量提醒" : "Usage alert") : "",
        [source, runId && (zh ? "运行 " : "Run ") + runId.slice(0, 8), turnId && (zh ? "回合 " : "Turn ") + turnId.slice(0, 8)].filter(Boolean).join(" · "),
        detail ? describe(detail, zh) : text,
        [at.slice(0, 19).replace("T", " ") + " UTC", typeof age === "number" && Number.isFinite(age) &&
          (zh ? "已运行 " + Math.floor(age / 60) + " 分 " + age % 60 + " 秒" : "Elapsed " + Math.floor(age / 60) + "m " + age % 60 + "s")].filter(Boolean).join(" · "),
        detail?.kind === "day" && detail.paused ? (zh ? "已暂停至明天。请核对用量，再决定是否恢复或调高额度。" : "Paused until tomorrow. Review usage before resuming or raising the limit.") :
        detail && (zh ? "触发时仍在运行。请查看调用明细，确认是否需要在会话中停止。" : "Still running at alert time. Check the calls and stop in the conversation if needed."),
        budgetsPlace(this.deps.organisation(), zh) + " · " + id.slice(0, 8)].filter(Boolean).join("\n");
    };
    const item: Alert = { id, at, ...(runtime && { runtime }), zh: describeFor(true), en: describeFor(false), deliveries: [],
      ...(detail && { kind: detail.kind }), ...(agentId && { agentId }), ...(turnId && { turnId }), ...(conversation && { conversation }), ...(runId && { runId }) };
    const targets = this.recipients();
    for (const { key, person, door } of targets) {
      const level = this.state.levels[key] ?? "all";
      const filtered = level === "off" || (level === "limits" && (!!runtime || detail?.kind === "calls"));
      const combined = turnId && detail?.kind !== "day" && this.state.recent.some(old => old.kind !== "day" && old.turnId === turnId && old.agentId === agentId &&
        old.deliveries.some(d => d.key === key && (d.status === "accepted" || d.status === "pending")));
      item.deliveries.push({ key, person, door, status: filtered ? "filtered" : combined ? "combined" : "pending" });
    }
    const previous = this.state;
    this.state = { ...previous, recent: [item, ...previous.recent].slice(0, 100) };
    if (runtime && agentId) {
      this.state.latest = { ...previous.latest, ["agent:" + agentId]: { event: runtime, id } };
      try { this.save(); } catch {
        this.state = previous;
        this.deps.log("Could not reserve runtime notice. No message sent.");
        return;
      }
    }
    if (!runtime) this.persist();
    void this.send(item, targets, link);
    return item;
  }
}
