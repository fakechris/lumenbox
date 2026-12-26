/**
 * The office writes (INV-754): FeishuWrite and DingTalkWrite, one function each, called from the
 * tool dispatcher with the connection already authorised. Here rather than in tools.ts so the
 * write path — key, duplicate check, read-back (INV-1395) — has room to be read whole.
 */

import { isDeepStrictEqual } from "node:util";
import { outcomeLine } from "../protocol/index.ts";
import { type OAuthProvider, scrubToken, tokenHeaders } from "./oauth.ts";
import { bitableKeyField, chunkBlocks, dingtalkEventBody, doorIdOf, doorIdsOf, eventWindow, feishuDocUrl, feishuEventBody, feishuTaskBody, instantOf, markdownToFeishuBlocks, readBackLine, sameTitle, writeKey, writeKeyUuid } from "./office-write.ts";
import type { ToolContext, ToolOutcome } from "./tools.ts";

export type ConnectorAuth = { provider: OAuthProvider; token: string };

/**
 * One JSON call through a connection, for the office tools (INV-754). No retry: a document create
 * has no key, and a create repeated after a lost answer is a second document. A lost answer is said
 * as unknown, with what to check, rather than tried again; the creates that do carry a key and a
 * read-back (INV-1395) are below.
 */
export async function connectorJson(
  auth: { provider: OAuthProvider; token: string },
  method: "GET" | "POST" | "PUT" | "PATCH",
  path: string,
  body?: unknown
): Promise<{ ok: true; json: Record<string, unknown> } | { ok: false; text: string; unknown?: true }> {
  let response: Response;
  let raw: string;
  const uncertain = (why: string) => ({
    ok: false as const, unknown: true as const,
    text: `${auth.provider.title} ${why}. Check the destination before trying again.`,
  });
  try {
    response = await fetch(`${auth.provider.apiBase}${path}`, {
      method,
      headers: {
        ...tokenHeaders(auth.provider, auth.token),
        ...(auth.provider.apiHeaders ?? {}),
        ...(body !== undefined ? { "content-type": "application/json; charset=utf-8" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    raw = scrubToken(await response.text(), auth.token);
  } catch {
    return uncertain("did not return a complete response");
  }
  if (response.status === 0 || response.status >= 500 || response.status === 408 || response.status === 202) {
    return uncertain(`did not confirm completion (HTTP ${response.status})`);
  }
  let json: Record<string, unknown> = {};
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length === 0) throw new Error();
    json = value;
  } catch {
    if (response.ok) return uncertain("returned no usable JSON object");
  }
  // Feishu answers 200 with a non-zero `code` on refusal; DingTalk answers non-2xx with `code`/`message`.
  const code = json.code;
  if (response.ok && code !== undefined && typeof code !== "number" && code !== "0") return uncertain("returned an unexpected application code");
  const refused = response.status < 200 || response.status >= 300 || (typeof code === "number" && code !== 0);
  if (refused) {
    const why = typeof json.msg === "string" ? json.msg : typeof json.message === "string" ? json.message : raw.slice(0, 300);
    return { ok: false, text: `${auth.provider.title} refused ${method} ${path.split("?")[0]} (HTTP ${response.status}${code !== undefined ? `, code ${String(code)}` : ""}): ${why}` };
  }
  return { ok: true, json };
}

function fail(message: string, uncertain?: true): ToolOutcome {
  const outcome = uncertain ? "unknown" : "failed";
  return { outcome, text: outcomeLine(outcome, message), isError: true };
}

function objectId(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function records(value: unknown, key: string): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(item => objectId(item?.[key]) !== "");
}

function unchecked(detail: string): ToolOutcome {
  return fail(`Duplicate check incomplete (${detail}). Nothing created in this call. Check existing items first.`);
}

// A first page without a match says nothing about remaining pages.
async function findExisting(auth: ConnectorAuth, path: string, key: "guid" | "event_id" | "id",
  matches: (item: Record<string, unknown>) => boolean | undefined, signal?: AbortSignal) {
  const ding = key === "id";
  const seen = new Set<string>();
  let cursor = "";
  do {
    if (signal?.aborted) return { error: "cancelled" };
    const suffix = cursor ? `&${ding ? "nextToken" : "page_token"}=${encodeURIComponent(cursor)}` : "";
    const answer = await connectorJson(auth, "GET", path + suffix);
    if (!answer.ok) return { error: answer.text };
    const page = (ding ? answer.json : answer.json.data) as Record<string, unknown> | undefined;
    const items = ding ? page?.events : page?.items;
    if (!records(items, key)) return { error: "invalid list" };
    for (const item of items) {
      const match = matches(item);
      if (match === undefined) return { error: "incomplete event times" };
      if (match) return { existing: item };
    }
    const next = ding ? page?.nextToken : page?.has_more ? page.page_token : undefined;
    cursor = objectId(next);
    if ((!cursor && (next || (!ding && page?.has_more))) || seen.has(cursor)) return { error: "invalid continuation" };
    seen.add(cursor);
  } while (cursor);
  return { existing: undefined };
}

async function verifyCreate(auth: ConnectorAuth, base: string, id: string, what: string, path: string[]) {
  if (!id) return readBackLine({ ok: false, text: "no object id came back" }, what);
  const read = await connectorJson(auth, "GET", `${base}/${encodeURIComponent(id)}`);
  if (!read.ok) return readBackLine(read, what);
  let value: unknown = read.json;
  for (const key of path) value = (value as Record<string, unknown> | undefined)?.[key];
  return readBackLine(value === id ? { ok: true } : { ok: false, text: "missing or mismatched object id" }, what);
}

// A collision can prevent another create without establishing all requested effects.
function duplicate(id: unknown, verified: boolean, detail: string): ToolOutcome {
  const note = `Nothing created. duplicate_of ${id}. ${detail}`;
  return verified ? { text: `${outcomeLine("ok")} ${note}` }
    : fail(`${note} Requested details or recipients are unconfirmed. Inspect this item before retrying.`, true);
}

function eventTime(value: unknown): number {
  const iso = typeof value === "string" ? value : (value as { dateTime?: string } | undefined)?.dateTime;
  return typeof iso === "string" && /(?:Z|[+-]\d\d:\d\d)$/i.test(iso) ? Date.parse(iso) : NaN;
}

/** `domain` is the tenant's Feishu host (AGENTBOX_FEISHU_DOMAIN), read by the caller: it makes document links. */
export async function feishuWrite(input: Record<string, unknown>, context: ToolContext, auth: ConnectorAuth, domain: string | undefined): Promise<ToolOutcome> {
  const me = doorIdOf(context.callerIdentities, "feishu");
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map(item => item.trim()) : []);
  const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  const zone = text(input.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const data = (json: Record<string, unknown>) => (json.data ?? {}) as Record<string, any>;
  // Appends in order, 50 blocks a call; stops at the first refusal and says how far it got.
  const appendMarkdown = async (documentId: string, markdown: string): Promise<{ added: number; failed?: string; unknown?: true }> => {
    let added = 0;
    for (const chunk of chunkBlocks(markdownToFeishuBlocks(markdown))) {
      const reply = await connectorJson(auth, "POST", `/docx/v1/documents/${encodeURIComponent(documentId)}/blocks/${encodeURIComponent(documentId)}/children`, { children: chunk, index: -1 });
      if (!reply.ok) return { added, failed: reply.text, ...(reply.unknown ? { unknown: true } : {}) };
      added += chunk.length;
    }
    return { added };
  };
  switch (String(input.action ?? "")) {
    case "doc_create": {
      const title = text(input.title);
      if (title === "" || title.length > 800) return fail("doc_create needs a title of 1–800 characters");
      const created = await connectorJson(auth, "POST", "/docx/v1/documents", { title, ...(text(input.folder_token) ? { folder_token: text(input.folder_token) } : {}) });
      if (!created.ok) return fail(created.text, created.unknown);
      const id = objectId(data(created.json).document?.document_id);
      // Feishu said yes but named no document: something may exist, and nothing after this can address it.
      if (id === "") return fail("Feishu accepted doc_create but returned no document id, so the document may or may not exist and cannot be shared or written to — check Feishu Docs for the title before trying again", true);
      let incomplete = false;
      const lines = [`Created "${title}" (document ${id}).`];
      // A document the app creates is invisible to everyone else until someone is added.
      const grant = (openId: string, perm: "edit" | "full_access") =>
        connectorJson(auth, "POST", `/drive/v1/permissions/${encodeURIComponent(id)}/members?type=docx`, { member_type: "openid", member_id: openId, perm, type: "user" });
      if (me !== undefined) {
        // A person can carry more than one feishu: identity (a replaced door leaves the old
        // one behind), and an open_id is only valid for the app that issued it — so try each,
        // newest first, and stop at the one this app accepts.
        let added = await grant(me, "full_access");
        for (const older of doorIdsOf(context.callerIdentities, "feishu").filter(id => id !== me)) {
          if (added.ok || added.unknown) break;
          added = await grant(older, "full_access");
        }
        incomplete ||= !added.ok;
        lines.push(added.ok ? "The person who asked can open and edit it." : `Could not add the person who asked (${added.text}). If the connected Feishu app is not the one that runs this chat, their id differs between the two; the document exists but only the app can see it.`);
      } else {
        lines.push("Their Feishu id is not known here, so only the app can see it yet — ask whom to add, or share it with share_with.");
      }
      for (const other of strings(input.share_with)) {
        const shared = await grant(other, "edit");
        incomplete ||= !shared.ok;
        lines.push(shared.ok ? `Shared with ${other} (edit).` : `Could not share with ${other}: ${shared.text}`);
      }
      if (text(input.markdown) !== "") {
        const appended = await appendMarkdown(id, String(input.markdown));
        incomplete ||= appended.failed !== undefined;
        lines.push(appended.failed === undefined ? `Wrote ${appended.added} block(s).` : `Wrote ${appended.added} block(s), then stopped: ${appended.failed}`);
      }
      const url = feishuDocUrl(id, domain);
      lines.push(url !== undefined ? `Link: ${url}` : "Link: open Feishu Docs and search the title (set AGENTBOX_FEISHU_DOMAIN to get direct links).");
      if (incomplete) return fail(lines.join(" ") + " Check this document before repeating any step.", true);
      return { text: `${outcomeLine("ok")} ${lines.join(" ")}` };
    }
    case "doc_append": {
      const id = text(input.document_id);
      if (id === "" || text(input.markdown) === "") return fail("doc_append needs document_id and markdown");
      const appended = await appendMarkdown(id, String(input.markdown));
      return appended.failed === undefined
        ? { text: `${outcomeLine("ok")} Appended ${appended.added} block(s) to ${id}.` }
        : fail(`Appended ${appended.added} block(s) to ${id}, then stopped: ${appended.failed}`, appended.added > 0 ? true : appended.unknown);
    }
    case "bitable_add":
    case "bitable_update":
    case "bitable_search": {
      const app = text(input.app_token);
      const table = text(input.table_id);
      if (app === "" || table === "") return fail("Bitable actions need app_token and table_id (both are in the base's URL)");
      const base = `/bitable/v1/apps/${encodeURIComponent(app)}/tables/${encodeURIComponent(table)}/records`;
      if (input.action === "bitable_search") {
        const contains = (typeof input.contains === "object" && input.contains !== null ? input.contains : {}) as Record<string, unknown>;
        const conditions = Object.entries(contains).map(([field_name, value]) => ({ field_name, operator: "contains", value: [String(value)] }));
        const found = await connectorJson(auth, "POST", `${base}/search?page_size=50`, conditions.length > 0 ? { filter: { conjunction: "and", conditions } } : {});
        if (!found.ok) return fail(found.text);
        if (!records(data(found.json).items, "record_id")) return fail("No usable search results returned.");
        const items = (data(found.json).items ?? []) as { record_id: string; fields: Record<string, unknown> }[];
        // Text cells come back as [{text, type}]; flattened so the model reads values, not structure.
        const flat = items.map(item => ({ record_id: item.record_id, fields: Object.fromEntries(Object.entries(item.fields ?? {}).map(([key, value]) => [key, Array.isArray(value) ? value.map(part => (typeof part === "object" && part !== null && "text" in part ? (part as { text: string }).text : part)).join("") : value])) }));
        return { text: `${outcomeLine("ok")} ${items.length} record(s)${data(found.json).has_more ? " (more exist; narrow the search)" : ""}.\n${JSON.stringify(flat).slice(0, 20_000)}` };
      }
      const fields = (typeof input.fields === "object" && input.fields !== null ? input.fields : undefined) as Record<string, unknown> | undefined;
      if (fields === undefined || Object.keys(fields).length === 0) return fail(`${String(input.action)} needs fields`);
      if (input.action === "bitable_add") {
        // Before: a row with the same key value is this row already written.
        const keyField = bitableKeyField(fields);
        if (keyField !== undefined) {
          const same = await connectorJson(auth, "POST", `${base}/search?page_size=1`, { filter: { conjunction: "and", conditions: [{ field_name: keyField.name, operator: "is", value: [keyField.value] }] } });
          if (!same.ok) return unchecked(same.text);
          const matches = data(same.json).items;
          if (!records(matches, "record_id")) return unchecked("invalid record list");
          const existing = matches[0];
          if (existing !== undefined) {
            const row = existing.fields as Record<string, unknown> | undefined;
            const verified = Object.entries(fields).every(([key, value]) => isDeepStrictEqual(row?.[key], value));
            return duplicate(existing.record_id, verified, "Use bitable_search to check the row and bitable_update for changes.");
          }
        }
        if (context.signal?.aborted) return unchecked("cancelled");
        const added = await connectorJson(auth, "POST", `${base}?client_token=${writeKeyUuid("feishu", "bitable", app, table, fields)}`, { fields });
        if (!added.ok) return fail(added.text, added.unknown);
        const id = objectId(data(added.json).record?.record_id);
        // After: the create's answer is the vendor accepting the request; reading the row back is it being there.
        const read = await verifyCreate(auth, base, id, `Record ${id}`, ["data", "record", "record_id"]);
        return read.outcome === "ok" ? { text: `${outcomeLine("ok")} Added record ${id}. ${read.text}` } : fail(read.text, true);
      }
      const record = text(input.record_id);
      if (record === "") return fail("bitable_update needs record_id");
      const updated = await connectorJson(auth, "PUT", `${base}/${encodeURIComponent(record)}`, { fields });
      return updated.ok ? { text: `${outcomeLine("ok")} Updated record ${record}: ${Object.keys(fields).join(", ")}.` } : fail(updated.text, updated.unknown);
    }
    case "calendar_event": {
      const summary = text(input.summary);
      const startMs = instantOf(text(input.start), zone);
      const endMs = instantOf(text(input.end), zone);
      if (summary === "" || startMs === undefined || endMs === undefined || endMs <= startMs) return fail("calendar_event needs summary, and a start before its end (\"2026-10-03 15:00\" with timezone, or ISO with an offset)");
      const primary = await connectorJson(auth, "POST", "/calendar/v4/calendars/primary");
      if (!primary.ok) return fail(`${primary.text} (the app needs its bot capability turned on to have a calendar)`);
      const calendarId = String((data(primary.json).calendars ?? [])[0]?.calendar?.calendar_id ?? "");
      if (calendarId === "") return fail("Feishu returned no primary calendar for the connected app, so no event was created (the app needs its bot capability turned on to have a calendar)");
      const events = `/calendar/v4/calendars/${encodeURIComponent(calendarId)}/events`;
      // Before: an event of this title with this time span is this event already written.
      const window = eventWindow(startMs, endMs);
      const { existing, error } = await findExisting(auth,
        `${events}?start_time=${window.fromS}&end_time=${window.toS}&page_size=50`, "event_id",
        item => {
          if (!sameTitle(item.summary, summary)) return false;
          const start = (item.start_time as { timestamp?: string })?.timestamp;
          const end = (item.end_time as { timestamp?: string })?.timestamp;
          if (start && start !== String(window.fromS)) return false;
          return start && end ? end === String(window.toS) : undefined;
        }, context.signal);
      if (error || context.signal?.aborted) return unchecked(error ?? "cancelled");
      if (existing !== undefined) {
        const link = typeof existing.app_link === "string" ? existing.app_link : "";
        const verified = !me && !strings(input.attendees).length && (!text(input.description) || existing.description === text(input.description));
        return duplicate(existing.event_id, verified, `Matching calendar entry. ${link}`);
      }
      const created = await connectorJson(auth, "POST", `${events}?idempotency_key=${writeKey("feishu", "event", calendarId, summary, window.fromS, window.toS)}`,
        feishuEventBody({ summary, description: text(input.description), startMs, endMs, timezone: zone }));
      if (!created.ok) return fail(created.text, created.unknown);
      const event = data(created.json).event ?? {};
      const eventId = objectId(event.event_id);
      // After: read it back before inviting anyone to it.
      const read = await verifyCreate(auth, events, eventId, `The event ${eventId}`, ["data", "event", "event_id"]);
      if (read.outcome !== "ok") return fail(read.text, true);
      const invite = [...(me !== undefined ? [me] : []), ...strings(input.attendees).filter(id => id !== me)];
      const lines = [`Created "${summary}" on the app's calendar (${eventId}, read back).`];
      if (invite.length > 0) {
        const invited = await connectorJson(auth, "POST", `${events}/${encodeURIComponent(eventId)}/attendees?user_id_type=open_id`,
          { attendees: invite.map(user_id => ({ type: "user", user_id })), need_notification: true });
        if (!invited.ok) return fail(`${lines[0]} Check attendees before inviting again. ${invited.text}`, true);
        lines.push(`Invited ${invite.length} person(s)${me !== undefined ? ", including the person who asked, so it is on their calendar" : ""}.`);
      } else {
        lines.push("Nobody is invited, so it is on the app's calendar only — say so, or add attendees.");
      }
      if (typeof event.app_link === "string") lines.push(`Link: ${event.app_link}`);
      return { text: `${outcomeLine("ok")} ${lines.join(" ")}` };
    }
    case "task_create": {
      const summary = text(input.summary);
      if (summary === "") return fail("task_create needs a summary");
      const dueText = text(input.due);
      const dueMs = dueText === "" ? undefined : instantOf(dueText, zone);
      if (dueText !== "" && dueMs === undefined) return fail("due is not a time I can read — use \"2026-10-03\", \"2026-10-03 18:00\" with timezone, or ISO");
      const assignees = strings(input.assignees);
      // A task the app creates is visible only to its members: the person who asked follows it.
      const body = feishuTaskBody({ summary, description: text(input.description), ...(dueMs !== undefined ? { dueMs, allDay: /^\d{4}-\d{2}-\d{2}$/.test(dueText) } : {}), assignees, followers: me !== undefined ? [me] : [] });
      // Before: an open task of this title is this task already written (the vendor offers no key for tasks).
      const { existing, error } = await findExisting(auth, "/task/v2/tasks?page_size=50&completed=false&user_id_type=open_id",
        "guid", item => sameTitle(item.summary, summary), context.signal);
      if (error || context.signal?.aborted) return unchecked(error ?? "cancelled");
      if (existing !== undefined) {
        const members = existing.members as Record<string, unknown>[];
        const required = (body.members ?? []) as Record<string, unknown>[];
        const verified = required.every(person => Array.isArray(members) && members.some(member =>
          member?.id === person.id && member.role === person.role)) &&
          (!body.description || body.description === existing.description) && (!body.due || isDeepStrictEqual(body.due, existing.due));
        return duplicate(existing.guid, verified, `Open task with this title. ${typeof existing.url === "string" ? existing.url : ""}`);
      }
      const created = await connectorJson(auth, "POST", "/task/v2/tasks?user_id_type=open_id", body);
      if (!created.ok) return fail(created.text, created.unknown);
      const task = data(created.json).task ?? {};
      const guid = objectId(task.guid);
      const read = await verifyCreate(auth, "/task/v2/tasks", guid, `The task ${guid}`, ["data", "task", "guid"]);
      if (read.outcome !== "ok") return fail(read.text, true);
      return { text: `${outcomeLine("ok")} Created task "${summary}" (${guid}, read back)${me === undefined && assignees.length === 0 ? " — nobody is a member, so only the app can see it; say so" : ""}.${typeof task.url === "string" ? ` Link: ${task.url}` : ""}` };
    }
    case "task_complete": {
      const guid = text(input.task_guid);
      if (guid === "") return fail("task_complete needs task_guid");
      const done = await connectorJson(auth, "PATCH", `/task/v2/tasks/${encodeURIComponent(guid)}`, { task: { completed_at: String(Date.now()) }, update_fields: ["completed_at"] });
      return done.ok ? { text: `${outcomeLine("ok")} Marked ${guid} complete.` } : fail(done.text, done.unknown);
    }
    default:
      return fail("FeishuWrite needs an action: doc_create, doc_append, bitable_add, bitable_update, bitable_search, calendar_event, task_create or task_complete");
  }
}


export async function dingtalkWrite(input: Record<string, unknown>, context: ToolContext, auth: ConnectorAuth): Promise<ToolOutcome> {
  const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  // Only ever the person who asked: the app's token can act for anyone in the company, so an id the
  // call names is believed only when it is one of the asker's own DingTalk identities.
  const mine = doorIdsOf(context.callerIdentities, "dingtalk");
  const named = text(input.operator_union_id);
  if (mine.length === 0) return fail("DingTalk acts for the person who asked, and they have no linked DingTalk identity here — ask them to link DingTalk; another person's id is not accepted");
  if (named !== "" && !mine.includes(named)) return fail("operator_union_id is not the DingTalk identity of the person who asked — DingTalk writes act only for them; leave it out");
  const operator = named !== "" ? named : mine[0]!;
  if (input.action === "doc_create") {
    const name = text(input.name);
    if (name === "") return fail("doc_create needs a name");
    let workspace = text(input.workspace_id);
    if (workspace === "") {
      const mine = await connectorJson(auth, "GET", `/v2.0/wiki/mineWorkspaces?operatorId=${encodeURIComponent(operator)}`);
      if (!mine.ok) return fail(mine.text);
      workspace = String((mine.json.workspace as { workspaceId?: string } | undefined)?.workspaceId ?? "");
      if (workspace === "") return fail("DingTalk did not return a My Documents space for this person; pass workspace_id");
    }
    const created = await connectorJson(auth, "POST", `/v1.0/doc/workspaces/${encodeURIComponent(workspace)}/docs`, { name, docType: "DOC", operatorId: operator });
    if (!created.ok) return fail(created.text, created.unknown);
    const link = text(created.json.url);
    const doc = objectId(created.json.docKey);
    if (!doc || created.json.workspaceId !== workspace || !URL.canParse(link) || !/^https?:\/\//i.test(link)) {
      return fail(`Unconfirmed document "${name}" (${doc || "no key"}). Check the workspace before creating another copy.`, true);
    }
    return { text: `${outcomeLine("ok")} Created the DingTalk document "${name}" (${doc}), empty — writing its body is not supported yet, so tell the person to paste it or use a file. Link: ${link}` };
  }
  if (input.action === "calendar_event") {
    const summary = text(input.summary);
    const zone = text(input.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const startMs = instantOf(text(input.start), zone);
    const endMs = instantOf(text(input.end), zone);
    if (summary === "" || startMs === undefined || endMs === undefined || endMs <= startMs) return fail("calendar_event needs summary, and a start before its end");
    const attendees = Array.isArray(input.attendees) ? input.attendees.filter((id): id is string => typeof id === "string" && id.trim() !== "") : [];
    const events = `/v1.0/calendar/users/${encodeURIComponent(operator)}/calendars/primary/events`;
    const { existing, error } = await findExisting(auth,
      `${events}?timeMin=${encodeURIComponent(new Date(startMs).toISOString())}&timeMax=${encodeURIComponent(new Date(endMs).toISOString())}&maxResults=50`,
      "id", item => {
        if (!sameTitle(item.summary, summary)) return false;
        const start = eventTime(item.start);
        const end = eventTime(item.end);
        return Number.isFinite(start) && Number.isFinite(end) ? start === startMs && end === endMs : undefined;
      }, context.signal);
    if (error || context.signal?.aborted) return unchecked(error ?? "cancelled");
    if (existing !== undefined) {
      const verified = !attendees.length && (!text(input.description) || existing.description === text(input.description));
      return duplicate(existing.id, verified, "Matching calendar entry.");
    }
    const created = await connectorJson(auth, "POST", events, dingtalkEventBody({ summary, description: text(input.description), startMs, endMs, timezone: zone, attendees }));
    if (!created.ok) return fail(created.text, created.unknown);
    const id = objectId(created.json.id);
    const read = await verifyCreate(auth, events, id, `The event ${id}`, ["id"]);
    if (read.outcome !== "ok") return fail(read.text, true);
    return { text: `${outcomeLine("ok")} Created "${summary}" on the person's DingTalk calendar${attendees.length > 0 ? `, inviting ${attendees.length}` : ""} (event ${id}, read back).` };
  }
  return fail("DingTalkWrite needs an action: doc_create or calendar_event");
}
