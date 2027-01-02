/**
 * An organisation with invented people for the console's layout checks (ui-requests.mjs, ui-audit.mjs, ui-join-wait.mjs): two Admins, a member
 * with the audit duty, four people asking to join, one of them declined before and one removed, and a held directory sync.
 * The department's line names its Admin by their sign-in, as lines written before 0.5.34 do. The vendor is a stand-in: a
 * sign-in's code is who signs in, and the bot's messages are kept in `sent` instead of leaving this computer.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as lark from "@larksuiteoapi/node-sdk";
import { resetConfigEnvForTests } from "../../src/config.ts";
import { directorySource } from "../../src/host/directory.ts";
import { startWebServer } from "../../src/web/server.ts";
import { makeSession, SESSION_COOKIE, sessionKey } from "../../src/web/session.ts";

const KEYS = ["AGENTBOX_HOME", "AGENTBOX_PUBLIC_URL", "AGENTBOX_EXPOSURE", "AGENTBOX_UI_TOKEN", "FIXTURE_APP_ID", "FIXTURE_APP_SECRET"];
const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
const TOKEN = "joining-fixture";
export const shots = process.env.UI_LAYOUT_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

/** Feishu as the sign-in asks it. */
const vendor = async (url, init = {}) => {
  const address = String(url), ok = body => Response.json({ code: 0, ...body });
  if (address.includes("tenant_access_token")) return ok({ tenant_access_token: "fixture", expire: 7200 });
  if (address.includes("oauth/token")) return ok({ access_token: String(init.body).match(/"code":"([^"]+)"/)?.[1] ?? new URLSearchParams(String(init.body)).get("code"), expires_in: 7200 });
  if (address.includes("user_info")) { const who = new Headers(init.headers).get("authorization").slice("Bearer ".length); return ok({ data: { open_id: who, name: who, tenant_key: "fixture" } }); }
  const user = address.match(/contact\/v3\/users\/([A-Za-z]+)/)?.[1];
  return ok({ data: user === undefined ? {} : { user: { open_id: user, department_ids: ["10"] } } });
};

/** `bot`: the channel's bot runs too, and what it writes is in `sent`. */
export async function installation({ bot = false } = {}) {
  const sent = [];
  lark.defaultHttpInstance.defaults.adapter = async config => {
    const url = String(config.url), data = typeof config.data === "string" ? JSON.parse(config.data) : config.data;
    if (url.includes("im/v1/messages")) sent.push({ to: data.receive_id, text: JSON.parse(data.content).text });
    return { data: url.includes("tenant_access_token") ? { code: 0, tenant_access_token: "fixture", expire: 7200 } : { code: 0, data: { message_id: "om_fixture" } }, status: 200, statusText: "OK", headers: {}, config };
  };
  for (const key of KEYS) delete process.env[key];
  const home = mkdtempSync(join(tmpdir(), "lumen-joining-"));
  process.env.AGENTBOX_HOME = home;
  if (bot) Object.assign(process.env, { FIXTURE_APP_ID: "app", FIXTURE_APP_SECRET: "fixture" });
  const save = (name, data) => writeFileSync(join(home, name), JSON.stringify(data));
  const ago = minutes => new Date(Date.now() - minutes * 60_000).toISOString(), day = 24 * 60;
  const source = directorySource("fixture", 1, "app", "feishu");
  const gone = ["Ivy Chan", "Leo Marsh", "Nora Diaz", "Omar Haddad", "Pia Lund", "Quinn Abbott", "Ravi Shah", "Tara Blake", "Uma Patel", "Vic Stone"].map((name, n) => ({ subject: `gone${n}`, name }));
  const departments = [["10", "Design"], ["20", "Sales"], ["30", "Engineering"]].map(([vendorId, name]) => ({ vendorId, name, parentVendorId: null }));
  const people = [["Ada", "Ada Lin", "10", "Product designer"], ["Ben", "Ben Ortiz", "20", "Account manager"], ["Cho", "Cho Park", "30", "Engineer"]]
    .map(([vendorSubject, name, department, title]) => ({ vendorSubject, name, departmentVendorIds: [department], title }));
  save("channels.json", { channels: [{ id: "fixture", name: "Feishu", type: "feishu", incarnation: 1, boxId: "default", createdAt: ago(99 * day) }] });
  save("config.json", { personalBoxQuota: 1, personalBoxAt: "activation", env: { FIXTURE_APP_ID: "app", FIXTURE_APP_SECRET: "fixture" } });
  save("directory.json", { fixture: { source, syncedAt: ago(60), snapshot: { departments, people } } });
  save("principals.json", { installation: { mode: "organisation" }, principals: [
    { id: "p-olivia", name: "Olivia Hart", role: "admin", identities: ["fixture:Olivia"] }, { id: "p-sam", name: "Sam Reyes", role: "admin", identities: ["fixture:Sam"] },
    { id: "p-dee", name: "Dee Novak", role: "driver", identities: ["fixture:Dee"], adminScopes: ["audit"] },
    ...gone.map(({ subject, name }, n) => ({ id: `fixture:${subject}`, name, role: n === 3 ? "admin" : "driver", identities: [`fixture:${subject}`] }))] });
  writeFileSync(join(home, "administration.jsonl"), `${JSON.stringify({ at: ago(12 * day), by: "p-olivia", role: "admin", door: "fixture", act: "people.remove", person: "fixture:Cho", before: "driver" })}\n`);
  const ledger = [
    [40 * day, { type: "activate-person", subject: "Cho", name: "Cho Park", role: "driver", by: "p-olivia", listed: true }],
    [40 * day, { type: "enrolled", people: [{ subject: "Cho", principalId: "fixture:Cho" }] }],
    [30 * day, { type: "activate-department", by: "fixture:Olivia", role: "driver", department: { vendorId: "20", name: "Sales" }, includeSub: false, count: 10, alreadyActive: 0, people: gone }],
    [30 * day, { type: "enrolled", people: gone.map(({ subject }) => ({ subject, principalId: `fixture:${subject}` })) }],
    [9 * day, { type: "request", subject: "Ben", name: "Ben Ortiz" }],
    [9 * day - 30, { type: "dismiss", subject: "Ben", name: "Ben Ortiz", by: "p-sam", reason: "Use your work account, not the client one" }],
    [180, { type: "request", subject: "Ben", name: "Ben Ortiz" }], [95, { type: "request", subject: "Cho", name: "Cho Park" }],
    [60, { type: "hold", reason: "many", standing: 10, people: gone }],
    [40, { type: "request", subject: "Gil", name: "Gil Roman" }], [5, { type: "request", subject: "Ada", name: "Ada Lin" }],
  ];
  writeFileSync(join(home, "activations.jsonl"), ledger.map(([at, event]) => `${JSON.stringify({ at: ago(at), source, ...event })}\n`).join(""));
  resetConfigEnvForTests();
  let listening = "";
  const stop = await startWebServer({ port: 0, host: "127.0.0.1", token: TOKEN, useBox: false, desktop: false, onLog: () => {}, onReady: url => { listening = url; },
    loginFetch: vendor,
    personalBoxDriver: { start: async () => "http://127.0.0.1:1", remove: async () => {} } });
  return { base: new URL(listening).origin, home, sent, stop: async () => { await stop(); rmSync(home, { recursive: true, force: true }); } };
}

/** The cookies of somebody signed in at the fixture, in a language. */
export const cookiesOf = (who, lang, base) => [
  { name: SESSION_COOKIE, value: encodeURIComponent(makeSession(`fixture:${who}`, sessionKey(TOKEN), 0)), url: base }, { name: "lumen-lang", value: lang, url: base }];

/** Puts the environment back as it was. */
export function restoreEnvironment() {
  for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  resetConfigEnvForTests();
}
