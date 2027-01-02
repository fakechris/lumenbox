/**
 * What the page reads about the installation (INV-1685, docs/22 §1a), and the refusal a personal
 * installation gives every add-person act (INV-1689): 409, the sentence in the reader's language,
 * and the manual page that says how to work with others. There is no conversion route: a
 * personal installation is never turned into an organisation.
 */
import { dirname } from "node:path";
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { unrecorded } from "./admin-act.ts";
import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import { apiError } from "./api-error.ts";
import { readOrg } from "../host/org-db.ts";
import { editionEvidence, holdsSeveralPeople, PersonalInstallationOnly } from "../host/installation.ts";
import type { Principals } from "../host/principals.ts";
import { cleanName, type InstallationIdentity } from "./installation-identity.ts";
import { manualPage, PERSONAL_ONLY_PAGE } from "./manual-link.ts";
import { confirmMerge, declineMerge, MergeRefused, mergePreview, type MergePaths } from "../host/self-merge.ts";

/**
 * `GET /api/installation` also says which installation this is to a phone (installation-identity.ts, INV-2751): its
 * stable `id`, the `name` phones show, and whether that name was given. `POST /api/installation/name` (`{ name }`,
 * `null` or blank for the default, and `previous` to refuse a name changed meanwhile) is the Owner's or an Admin's, written to the administration ledger first.
 */
export async function installationRoute(route: string, deps: {
  principals: Principals; identity: InstallationIdentity; record: WriteAdminAct; refusedAdmin: () => boolean; readJson: () => Promise<Record<string, unknown>>;
}): Promise<{ status: number; body: unknown } | undefined> {
  const identity = () => ({ id: deps.identity.id(), name: deps.identity.name(), named: deps.identity.named() });
  if (route === "GET /api/installation") return { status: 200, body: { installation: deps.principals.installation(), identity: identity() } };
  if (route !== "POST /api/installation/name") return undefined;
  if (deps.refusedAdmin()) return { status: 0, body: undefined };
  const body = await deps.readJson();
  if (body.name !== null && typeof body.name !== "string") return { status: 400, body: apiError("body-invalid") };
  const before = deps.identity.name();
  // The console sends the name it showed: another Admin's change since then is shown, not written over.
  if (typeof body.previous === "string" && body.previous !== before) return { status: 409, body: { ...apiError("installation-renamed"), reread: true } };
  const after = body.name === null ? undefined : cleanName(body.name);
  const refused = unrecorded(deps.record, { act: "installation.rename", before, after: after ?? "(default)" }); if (refused) return refused;
  deps.identity.rename(after ?? null);
  return { status: 200, body: { identity: identity() } };
}

/** The status and body fields for an error a route threw: on a personal installation's refusal, 409 with the sentence, `needs` and the manual page. */
export function routeErrorReply(error: unknown, locale: Locale): { status?: number; error?: string; needs?: string; manual?: string } {
  if (!(error instanceof PersonalInstallationOnly)) return {};
  return { status: 409, error: tr(error.key, locale), needs: error.needs, manual: manualPage(PERSONAL_ONLY_PAGE, locale) };
}

/**
 * "These are all me" (INV-1698, src/host/self-merge.ts): the preview, and the confirmation that
 * writes the merge's journal. The merge itself runs at the next start, so the page restarts the
 * server after a 200. Admins only — on the desktop app, the operator holding the UI token.
 *
 * INV-1706: `{ decline: true, digest }` is the person's "these are not all me" (`declineMerge`),
 * and the preview carries `severalPeople` (`holdsSeveralPeople`), which People shows as a notice.
 * INV-2423: it carries `edition` too — which edition this is and why (`editionEvidence`) — which People says in one line.
 */
export async function mergeRoute(route: string, deps: {
  paths: () => MergePaths; desktop: boolean; doorType: (door: string) => string | undefined;
  refusedAdmin: () => boolean; readJson: () => Promise<Record<string, unknown>>; by: () => string; log: (line: string) => void; record: WriteAdminAct;
}): Promise<{ status: number; body: unknown } | undefined> {
  if (route !== "GET /api/installation/merge" && route !== "POST /api/installation/merge") return undefined;
  if (deps.refusedAdmin()) return { status: 0, body: undefined };
  if (route === "GET /api/installation/merge") {
    const paths = deps.paths();
    const raw = readOrg(paths.roster);
    const roster: unknown = raw === undefined ? undefined : JSON.parse(raw);
    const edition = editionEvidence(roster, deps.desktop, dirname(paths.roster));
    return { status: 200, body: { ...mergePreview(paths, { desktop: deps.desktop, doorType: deps.doorType }), severalPeople: holdsSeveralPeople(roster, deps.desktop), edition } };
  }
  const body = await deps.readJson();
  const declining = body.decline === true;
  if ((body.confirm === true) === declining || typeof body.digest !== "string") return { status: 400, body: apiError("merge-confirm-needed") };
  const refused = unrecorded(deps.record, { act: declining ? "installation.merge-declined" : "installation.merge", subject: body.digest }); if (refused) return refused;
  try {
    if (declining) {
      declineMerge(deps.paths(), { digest: body.digest, by: deps.by(), desktop: deps.desktop });
      deps.log(`installation: ${deps.by()} said the people on this desktop installation are not all one person; it stays an organisation, unchanged (INV-1706)`);
      return { status: 200, body: { state: "declined" } };
    }
    const journal = confirmMerge(deps.paths(), { digest: body.digest, ...(typeof body.name === "string" ? { name: body.name } : {}), by: deps.by(), desktop: deps.desktop });
    deps.log(`installation: ${journal.from.length} people confirmed to be one person by ${journal.by}; they are merged into the Owner "${journal.name}" at the next start (INV-1698)`);
    return { status: 200, body: { state: journal.state, name: journal.name, people: journal.from.length, restartNeeded: true } };
  } catch (error) {
    if (error instanceof MergeRefused) return { status: 409, body: { error: error.message, why: error.why } };
    throw error;
  }
}
