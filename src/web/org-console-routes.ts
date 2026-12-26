import { agentboxHome, configCredentialSource, loadConfig } from "../config.ts";
import type { Locale } from "../i18n/locale.ts";
import type { AdminScope, Principals } from "../host/principals.ts";
import { organisationStorage } from "../host/org-storage.ts";
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import type { ProviderProfile } from "../host/provider.ts";
import { modelPresets } from "./model-settings.ts";
import { changeDelegation, changeOrgRole, orgAdminPage } from "./org-admin.ts";

interface ConsoleDeps {
  principals: Principals;
  provider: ProviderProfile;
  locale: () => Locale;
  by: string;
  scopes: () => AdminScope[];
  refusedAdmin: () => boolean;
  record: WriteAdminAct;
  read: () => Promise<Record<string,unknown>>;
}

// A delegate may only choose a listed model on the already active, configured preset.
// Never infer a provider from a mutable endpoint, change a key or return settings here.
export function selection(live: ProviderProfile) {
  const saved = loadConfig();
  const active = modelPresets(live).find(p => p.name === saved.provider && p.label === live.label && p.keyPresent);
  if (!active || ["custom","compatible"].includes(active.name) ||
      ["AGENTBOX_PROVIDER","AGENTBOX_MODEL"].some(key => configCredentialSource(key) === "environment")) return undefined;
  const models = [...new Set([active.defaultModel, ...active.models].filter((m): m is string => !!m))];
  return { provider: active.name, current: live.model, models };
}

export function selectionPatch(input: Record<string, unknown>, live: ProviderProfile) {
  const choices = selection(live);
  if (!choices || choices.provider !== input.provider || choices.current !== input.previous ||
      Object.keys(input).some(key => !["provider","previous","model"].includes(key)) ||
      typeof input.model !== "string" || !choices.models.includes(input.model)) return undefined;
  return { model: input.model };
}

export async function consoleRoute(route: string, deps: ConsoleDeps): Promise<{status:number;body:unknown;mime?:string} | undefined> {
  if (!["GET /admin","GET /api/admin/storage","GET /api/admin/delegations","POST /api/admin/delegations",
    "POST /api/admin/role","GET /api/admin/sessions","GET /api/admin/selection"].includes(route)) return;
  const { principals, record } = deps;
  if (principals.installation().mode !== "organisation") return { status:404, body:{} };
  const scopes = deps.scopes();
  const delegated = (route === "GET /admin" && scopes.length > 0) ||
    (route === "GET /api/admin/storage" && scopes.includes("storage")) ||
    (route === "GET /api/admin/sessions" && scopes.includes("sessions")) ||
    (route === "GET /api/admin/selection" && scopes.includes("selection"));
  const denied = { status:0, body:{} };
  if (!delegated && deps.refusedAdmin()) return denied;
  switch (route) {
    case "GET /admin": return { status:200, body:orgAdminPage(deps.locale(), scopes.length ? scopes : undefined), mime:"text/html" };
    case "GET /api/admin/storage": return { status:200, body:organisationStorage(agentboxHome()) };
    case "GET /api/admin/delegations": return { status:200, body:{people:principals.delegationTargets()} };
    case "GET /api/admin/selection": return { status:200, body:selection(deps.provider) ?? {models:[]} };
    case "GET /api/admin/sessions": {
      const self = principals.signedIn(deps.by)?.id;
      return { status:200, body:{ people:principals.list().filter(p => p.role !== "admin" && p.id !== self).map(({id,name}) => ({id,name})) } };
    }
  }
  const body = await deps.read();
  principals.reload();
  if (deps.refusedAdmin()) return denied;
  return route === "POST /api/admin/role" ? changeOrgRole(principals, body, deps.by, record) : changeDelegation(principals, body, record);
}
