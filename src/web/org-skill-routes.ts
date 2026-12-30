/**
 * The organisation's skills, from the page (INV-2222, docs/109 §6): an Admin publishes a skill,
 * updates it, withdraws it, marks it required, and sees which boxes hold what the library says.
 * Admin only, every route; and only on an organisation — a personal installation has no library.
 *
 * A skill is published from one of three places, all ending in the same check (`publishRefusal`):
 * files the Admin uploaded (`files`), a skill of a template document (`template`, `skill`), or a
 * skill in a box the Admin may enter (`box`, `skill`). Publishing a name that is already
 * published is an update: a new version. The boxes are synced by the library's own change
 * (`attachOrgSkills`), not by the request: with hundreds of boxes the answer does not wait for
 * them, and the page shows who is behind until they are not.
 *
 * Three routes are a member's too, not only an Admin's: `POST /api/org-skills/offer` (a driver
 * offers a skill from a box they may enter), `GET /api/org-skills/offers/mine` (what became of
 * their offers, and the boxes they may offer from) and `GET /api/org-skills/box` (that box's skills).
 * An Admin reads what waits with its files and what the checks say of them
 * (`GET /api/org-skills/offers`), and approves or declines with a reason (`POST …/offers/decide`).
 */

import type { BoxEntry } from "../box/boxes.ts";
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import type { ErrorCode } from "../i18n/server-errors.ts";
import { join } from "node:path";
import type { InstallationMode } from "../host/installation.ts";
import { ORG_SKILL_SETUP_LEDGER, type OrgSkillSetup } from "../host/org-skill-setup.ts";
import { reviewWarnings, setupSummary } from "../host/org-skill-gate.ts";
import {
  fastForwardOrgSkillUpdate,
  inspectOrgSkillUpgrade,
  type InstallSkillBox,
  installOrgSkillToBox,
  revertLocalSkill,
} from "../host/org-skill-install.ts";
import { attachOrgSkills, type BoxSyncStatus, type OrgSkillSync, type OrgSkillsHost } from "../host/org-skill-sync.ts";
import { digestOf, type OrgSkillOffer, type OrgSkillRefusal, OrgSkills, publishRefusal, type SkillFiles, slugFor, validateOrgSkillNote } from "../host/org-skills.ts";
import { readShare } from "../host/skill-share.ts";
import { IMPORT_MAX_FILES } from "../host/skill-import.ts";
import { parseSkillFile, SKILL_FILENAME } from "../host/skills.ts";
import { parseTemplate } from "../host/template.ts";
import { unrecorded } from "./admin-act.ts";
import { apiError } from "./api-error.ts";

const REFUSAL: Record<OrgSkillRefusal, { status: number; code: ErrorCode }> = {
  personal: { status: 409, code: "org-skill-personal" },
  invalid: { status: 400, code: "org-skill-invalid" },
  credential: { status: 400, code: "org-skill-credential" },
  unknown: { status: 404, code: "org-skill-unknown" },
  unchanged: { status: 409, code: "org-skill-unchanged" },
};

/** Just enough of a box to read or install one of its local skills. */
export interface SkillBox extends InstallSkillBox {
  downloadFile?: Parameters<typeof readShare>[0]["downloadFile"];
}

export interface OrgSkillRouteDeps {
  library: OrgSkills;
  sync: Pick<OrgSkillSync, "status" | "syncBox">;
  /** The boxes of the installation the caller may enter, with each one's own skills directory. */
  boxes: () => readonly { id: string; name: string; work?: string; skills: string }[];
  box: (boxId: string) => SkillBox | undefined;
  /** Runs setup checks and refreshes a box's cached skill index after a local install or upgrade (INV-3410). */
  check?: (boxId: string) => Promise<unknown>;
  refreshSkills?: (boxId: string) => void | Promise<unknown>;
  readJson: () => Promise<Record<string, unknown>>;
  params: URLSearchParams;
  /** Answers the refusal itself and returns true when the caller is not an Admin. */
  refusedAdmin: () => boolean;
  /** The same for somebody who may not drive: a viewer offers nothing. */
  refusedDriver: () => boolean;
  /** What the organisation's required skills would run, and each box's person's answer (org-skill-setup.ts). */
  setup: Pick<OrgSkillSetup, "forBox" | "answer">;
  /** Unified administration ledger writer for rollback auditing (INV-3394). */
  record?: WriteAdminAct;
  /** Whether a person may agree for this box (`consentRule`). */
  mayConsent: (boxId: string, principalId: string) => boolean;
  boxName: (boxId: string) => string;
  /** Whom a box answers for, by name: its owner, or the box's name for a shared one. */
  boxOwnerName: (boxId: string) => string;
  /** Tells a member what became of their offer, where they are reached. The page shows it either way. */
  tell: (principalId: string, outcome: { decision: "approved" | "declined"; name: string; reason?: string }) => void;
  /** The signed-in person's principal id, or the operator's key. */
  by: () => string;
  nameOf: (principalId: string) => string;
  log: (line: string) => void;
}

/** A skill's files read out of a box: text files only, as an import reads a folder. */
async function readBoxSkill(box: SkillBox, dir: string): Promise<SkillFiles | string> {
  const files: Record<string, string> = {};
  const walk = async (at: string, prefix: string): Promise<string | undefined> => {
    for (const entry of (await box.listDir(at)).entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.type === "directory") {
        const problem = await walk(`${at}/${entry.name}`, `${prefix}${entry.name}/`);
        if (problem !== undefined) return problem;
      } else if (entry.type === "file") {
        if (Object.keys(files).length >= IMPORT_MAX_FILES) return `it has more than ${IMPORT_MAX_FILES} files`;
        const read = await box.readFile(`${at}/${entry.name}`);
        if (read.truncated === true) return `${prefix}${entry.name} is too long to read whole`;
        files[`${prefix}${entry.name}`] = read.content;
      }
    }
    return undefined;
  };
  try {
    return (await walk(dir, "")) ?? files;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export async function orgSkillRoute(route: string, deps: OrgSkillRouteDeps): Promise<{ status: number; body: unknown } | undefined> {
  if (!/^(GET|POST) \/api\/org-skills(\/|$)/.test(route)) return undefined;
  const members = [
    "POST /api/org-skills/offer",
    "POST /api/org-skills/preview",
    "GET /api/org-skills/offers/mine",
    "GET /api/org-skills/box",
    "GET /api/org-skills/consents/mine",
    "POST /api/org-skills/consent",
    "GET /api/org-skills/catalog",
    "GET /api/org-skills/upstream-diff",
    "POST /api/org-skills/install",
    "POST /api/org-skills/update",
    "POST /api/org-skills/revert",
  ].includes(route);
  if (members ? deps.refusedDriver() : deps.refusedAdmin()) return { status: 0, body: null };
  if (deps.library.mode() === "single-machine") return { status: 409, body: apiError("org-skill-personal") };
  const refused = (result: { code: OrgSkillRefusal; why: string }) => ({ status: REFUSAL[result.code].status, body: apiError(REFUSAL[result.code].code, { why: result.why }) });
  const offerView = (offer: OrgSkillOffer) => {
    const safe = deps.library.safeOffer(offer);
    return { ...safe, byName: deps.nameOf(safe.by), ...(safe.decidedBy !== undefined ? { decidedByName: deps.nameOf(safe.decidedBy) } : {}) };
  };
  // What the organisation's required skills would run in the boxes this person answers for, and their answer.
  // An answer says who gave it, by name: after a hand-over, the previous holder's (INV-2755).
  // Display-only masking: redact newly vaulted values in shown setup lines without ever blocking user consent.
  const withName = (skill: ReturnType<OrgSkillRouteDeps["setup"]["forBox"]>[number]) => {
    const named = skill.answer === undefined ? skill : { ...skill, answer: { ...skill.answer, byName: deps.nameOf(skill.answer.by) } };
    return { ...named, lines: deps.library.redactLines(named.lines) };
  };
  const mineToAnswer = () => deps.sync.status().filter(box => deps.mayConsent(box.boxId, deps.by())).map(box => ({ boxId: box.boxId, name: deps.boxName(box.boxId), skills: deps.setup.forBox(box.boxId).map(withName) }));
  if (route === "GET /api/org-skills/consents/mine") return { status: 200, body: { boxes: mineToAnswer() } };
  if (route === "POST /api/org-skills/consent") {
    const body = await deps.readJson();
    const boxId = String(body.box ?? ""), slug = String(body.slug ?? "");
    if (!deps.mayConsent(boxId, deps.by())) return { status: 403, body: apiError("org-skill-consent") };
    if (!(await deps.setup.answer(boxId, slug, body.agree === true, deps.by(), "page"))) return { status: 404, body: apiError("org-skill-unknown") };
    return { status: 200, body: { boxes: mineToAnswer() } };
  }
  if (route === "GET /api/org-skills/offers/mine") {
    const shared = deps.params.get("shared");
    if (shared !== null) {
      const wanted = deps.params.get("digest");
      const current = deps.library.getSafe(shared);
      if (!current || !deps.library.filesOf(current)) {
        return { status: 404, body: apiError("org-skill-unknown", { why: "This version is no longer available." }) };
      }
      const { slug, version, description, digest, note, required } = current;
      const payload = { slug, version, description, digest, required, ...(note !== undefined ? { note } : {}) };
      if (digest === wanted) return { status: 200, body: { shared: payload } };
      // Smoothly guide members holding an earlier published link to the current version without leaking unpublished drafts (INV-3395).
      const prior = deps.library.acts().find(
        act => act.slug === shared && act.digest === wanted && act.version !== undefined && (act.act === "publish" || act.act === "update" || act.act === "rollback"),
      );
      if (prior === undefined) {
        return { status: 404, body: apiError("org-skill-unknown", { why: "This version is no longer available." }) };
      }
      return { status: 200, body: { status: "superseded", superseded: { version: prior.version!, digest: wanted }, shared: payload } };
    }
    const offers = deps.library.offers().filter(offer => offer.by === deps.by()).map(offerView);
    const published = Object.fromEntries(
      deps.library.listSafe().map(skill => [
        skill.slug,
        { version: skill.version, digest: skill.digest, ...(skill.note !== undefined ? { note: skill.note } : {}) },
      ]),
    );
    return { status: 200, body: { offers, published, sources: deps.boxes().filter(box => deps.box(box.id) !== undefined).map(box => ({ id: box.id, name: box.name })) } };
  }
  if (route === "GET /api/org-skills/offers") {
    // Re-check files and note against current vault before showing to Admin; never echo raw content/note/diff if a credential is detected.
    const waiting = deps.library.offers().filter(offer => offer.state === "waiting").map(offer => {
      const files = deps.library.offerFiles(offer) ?? {};
      const held = deps.library.held();
      const fileRefusal = publishRefusal(offer.slug, files, held);
      const noteCheck = validateOrgSkillNote(offer.note, held);
      const check =
        fileRefusal !== undefined
          ? { ok: false, why: fileRefusal.why, code: fileRefusal.code }
          : !noteCheck.ok
            ? { ok: false, why: noteCheck.why, code: noteCheck.code }
            : { ok: true };
      const standing = deps.library.get(offer.slug);
      const isCredential = fileRefusal?.code === "credential" || (!noteCheck.ok && noteCheck.code === "credential");
      if (isCredential) {
        const { note: _note, description: _desc, name: _name, ...safe } = offerView(offer);
        return {
          ...safe, name: offer.slug, description: "", content: {}, check, warnings: [],
          replaces: standing?.version ?? null, diff: null,
        };
      }
      const before = standing !== undefined ? deps.library.filesOf(standing) : undefined;
      const diff = before !== undefined ? deps.library.safeDiff(before, files) : null;
      return {
        ...offerView(offer), content: files, check, warnings: reviewWarnings(files),
        setup: setupSummary(offer.slug, files), replaces: standing?.version ?? null, diff,
      };
    });
    return { status: 200, body: { offers: waiting } };
  }
  // Where each box's person stands on a required skill's lines: counts, and who declined by name. No reminder is sent from here.
  const consentOf = (slug: string) => {
    const states = boxes().flatMap(box => deps.setup.forBox(box.boxId).filter(entry => entry.slug === slug).map(entry => ({ box: box.boxId, state: entry.state })));
    if (states.length === 0) return undefined;
    return {
      agreed: states.filter(entry => entry.state === "agreed").length,
      waiting: states.filter(entry => entry.state === "waiting").length,
      declined: states.filter(entry => entry.state === "declined").map(entry => deps.boxOwnerName(entry.box)),
    };
  };
  const boxes = () => deps.sync.status();
  const view = () => {
    const boxes = deps.sync.status();
    const names = new Map(deps.boxes().map(box => [box.id, box.name]));
    const count = (state: BoxSyncStatus["state"]) => boxes.filter(box => box.state === state).length;
    return {
      skills: deps.library.listSafe().map(skill => {
        const files = deps.library.filesOf(skill) ?? {};
        const rawSetup = setupSummary(skill.slug, files);
        const mask = (text: string) => deps.library.redactDisplay(text);
        const setup =
          rawSetup === undefined
            ? undefined
            : {
                ...rawSetup,
                ...(rawSetup.install !== undefined ? { install: { run: mask(rawSetup.install.run), check: mask(rawSetup.install.check) } } : {}),
                ...(rawSetup.signIn !== undefined
                  ? { signIn: { name: mask(rawSetup.signIn.name), start: mask(rawSetup.signIn.start), check: mask(rawSetup.signIn.check) } }
                  : {}),
                programs: rawSetup.programs.map(mask),
                state: rawSetup.state.map(mask),
              };
        return {
          ...skill,
          byName: deps.nameOf(skill.by),
          warnings: deps.library.redactLines(reviewWarnings(files)),
          setup,
          consent: consentOf(skill.slug),
        };
      }),
      waiting: deps.library.offers().filter(offer => offer.state === "waiting").length,
      // A box holds every skill or is behind on the library as a whole: the counts are of boxes.
      boxes: { current: count("current"), behind: count("behind"), offline: count("offline"), each: boxes.map(box => ({ ...box, name: names.get(box.boxId) ?? box.boxId })) },
      sources: deps.boxes().map(box => ({ id: box.id, name: box.name })),
    };
  };
  if (route === "GET /api/org-skills") return { status: 200, body: view() };
  if (route === "GET /api/org-skills/catalog") {
    const skills = deps.library.listSafe().map(skill => ({
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
      version: skill.version,
      digest: skill.digest,
      required: skill.required,
      at: skill.at,
      byName: deps.nameOf(skill.by),
      files: skill.files,
      ...(skill.note !== undefined ? { note: skill.note } : {}),
    }));
    return { status: 200, body: { skills, sources: deps.boxes().map(box => ({ id: box.id, name: box.name })) } };
  }
  if (route === "GET /api/org-skills/upstream-diff") {
    const boxId = deps.params.get("box") ?? "";
    const slugParam = (deps.params.get("slug") ?? "").trim();
    const from = deps.boxes().find(box => box.id === boxId);
    const client = from === undefined ? undefined : deps.box(from.id);
    if (from === undefined || client === undefined) return { status: 404, body: apiError("org-skill-box") };
    const inspected = await inspectOrgSkillUpgrade(client, from.skills, slugParam, deps.library);
    if (!inspected.ok) {
      if (inspected.code === "unknown") return { status: 404, body: apiError("org-skill-unknown") };
      if (inspected.code === "missing_local") return { status: 404, body: apiError("org-skill-box") };
      return { status: 400, body: apiError("org-skill-invalid", { why: inspected.why }) };
    }
    const d = inspected.data;
    return {
      status: 200,
      body: {
        slug: d.slug,
        box: from.id,
        localPath: d.localPath,
        orgVersion: d.orgVersion,
        orgUpdatedAt: d.orgUpdatedAt,
        ...(d.orgNote !== undefined ? { orgNote: d.orgNote } : {}),
        ...(d.installedVersion !== undefined ? { installedVersion: d.installedVersion } : {}),
        localModified: d.localModified,
        localDigest: d.localDigest,
        status: d.status,
        diff: d.directDiff,
        ...(d.upstreamDiff !== undefined ? { upstreamDiff: d.upstreamDiff } : {}),
        ...(d.localDiff !== undefined ? { localDiff: d.localDiff } : {}),
        revisions: d.revisions,
      },
    };
  }
  if (route === "GET /api/org-skills/box") {
    const from = deps.boxes().find(box => box.id === deps.params.get("box"));
    const client = from === undefined ? undefined : deps.box(from.id);
    if (from === undefined || client === undefined) return { status: 404, body: apiError("org-skill-box") };
    const entries = await client.listDir(from.skills).then(listed => listed.entries, () => undefined);
    if (!entries) return { status: 503, body: apiError("org-skill-box") };
    return { status: 200, body: { skills: entries.filter(entry => entry.type === "directory" && !entry.name.startsWith(".")).map(entry => entry.name).sort() } };
  }
  if (route === "GET /api/org-skills/history") {
    const slugParam = deps.params.get("slug") ?? "";
    const acts = deps.library.actsSafe(slugParam).map(act => ({ ...act, byName: deps.nameOf(act.by) }));
    const versions = deps.library.versionsSafe(slugParam).map(version => ({ ...version, byName: deps.nameOf(version.by) }));
    return { status: 200, body: { acts, versions } };
  }
  if (route === "GET /api/org-skills/version") {
    const slugParam = (deps.params.get("slug") ?? "").trim();
    const versionParam = Number(deps.params.get("version") ?? "");
    if (slugParam === "" || !Number.isInteger(versionParam) || versionParam < 1) {
      return { status: 400, body: apiError("org-skill-invalid", { why: "Provide a skill slug and positive version number." }) };
    }
    const entry = deps.library.versionsSafe(slugParam).find(item => item.version === versionParam);
    if (entry === undefined) return { status: 404, body: apiError("org-skill-unknown") };
    const files = deps.library.filesAt(slugParam, versionParam);
    if (files === undefined) {
      return { status: 400, body: apiError("org-skill-invalid", { why: `Version ${versionParam} of ${slugParam} is unreadable or does not match its recorded digest.` }) };
    }
    const refusal = publishRefusal(slugParam, files, deps.library.held());
    if (refusal?.code === "credential") return refused(refusal);
    return { status: 200, body: { version: { ...entry, byName: deps.nameOf(entry.by) }, files } };
  }
  const body = await deps.readJson();
  const slug = typeof body.slug === "string" ? body.slug.trim() : "";
  const bodyNote = typeof body.note === "string" ? body.note : undefined;
  if (route === "POST /api/org-skills/install") {
    const boxId = typeof body.box === "string" ? body.box : "";
    const from = deps.boxes().find(box => box.id === boxId);
    const client = from === undefined ? undefined : deps.box(from.id);
    if (from === undefined || client === undefined) return { status: 404, body: apiError("org-skill-box") };
    const standing = deps.library.get(slug);
    const files = standing !== undefined ? deps.library.filesOf(standing) : undefined;
    if (standing === undefined || files === undefined) return { status: 404, body: apiError("org-skill-unknown") };
    if (standing.required) {
      return {
        status: 400,
        body: apiError("org-skill-invalid", { why: `${slug} is required by the organisation and is synced automatically.` }),
      };
    }
    const installed = await installOrgSkillToBox(client, from.skills, standing, files);
    if (!installed.ok) {
      if (installed.code === "conflict") {
        return {
          status: 409,
          body: { ...apiError("org-skill-install-conflict", { why: installed.why }), localModified: installed.localModified, hasUpstream: installed.hasUpstream },
        };
      }
      return refused({ code: installed.code, why: installed.why });
    }
    await (deps.check ? deps.check(from.id) : deps.refreshSkills?.(from.id));
    deps.log(`organisation skills: ${deps.by()} installed ${slug} v${standing.version} into ${from.name}`);
    return { status: 200, body: { ok: true, slug, version: standing.version, box: from.id, path: installed.path, upstream: installed.upstream } };
  }
  if (route === "POST /api/org-skills/update") {
    const boxId = typeof body.box === "string" ? body.box : "";
    const from = deps.boxes().find(box => box.id === boxId);
    const client = from === undefined ? undefined : deps.box(from.id);
    if (from === undefined || client === undefined) return { status: 404, body: apiError("org-skill-box") };
    const applied = await fastForwardOrgSkillUpdate(client, from.skills, slug, deps.library, { actor: `user:${deps.by()}` });
    if (applied.ok) {
      await (deps.check ? deps.check(from.id) : deps.refreshSkills?.(from.id));
      deps.log(`organisation skills: ${deps.by()} fast-forwarded ${slug} to v${applied.toVersion} in ${from.name} (rev ${applied.revisionId})`);
      return { status: 200, body: { ...applied, slug, box: from.id } };
    }
    if (applied.code === "modified") {
      const safe = deps.library.getSafe(slug);
      return {
        status: 200,
        body: {
          ok: true,
          mode: "needs_agent",
          slug,
          box: from.id,
          toVersion: safe?.version,
          localPath: `${from.skills}/${slug}`,
          ...(safe?.note !== undefined ? { orgNote: safe.note } : {}),
        },
      };
    }
    if (applied.code === "stale") return { status: 409, body: apiError("org-skill-local-modified", { why: applied.why }) };
    return refused({ code: applied.code, why: applied.why });
  }
  if (route === "POST /api/org-skills/revert") {
    const boxId = typeof body.box === "string" ? body.box : "";
    const revisionId = typeof body.revisionId === "string" ? body.revisionId : undefined;
    const from = deps.boxes().find(box => box.id === boxId);
    const client = from === undefined ? undefined : deps.box(from.id);
    if (from === undefined || client === undefined) return { status: 404, body: apiError("org-skill-box") };
    const reverted = await revertLocalSkill(client, from.skills, slug, {
      ...(revisionId !== undefined ? { revisionId } : {}),
      actor: `user:${deps.by()}`,
    });
    if (!reverted.ok) return refused({ code: reverted.code, why: reverted.why });
    await (deps.check ? deps.check(from.id) : deps.refreshSkills?.(from.id));
    deps.log(`organisation skills: ${deps.by()} reverted ${slug} to revision ${reverted.restoredRevisionId} in ${from.name}`);
    return { status: 200, body: { ...reverted, slug, box: from.id } };
  }
  if (route === "POST /api/org-skills/offer" || route === "POST /api/org-skills/preview") {
    const preview = route === "POST /api/org-skills/preview";
    const skill = typeof body.skill === "string" ? body.skill : "";
    const from = deps.boxes().find(box => box.id === body.box);
    const client = from === undefined ? undefined : deps.box(from.id);
    if (from === undefined || client === undefined || !/^[A-Za-z0-9._-]+$/.test(skill) || skill.startsWith(".")) return { status: 404, body: apiError("org-skill-box") };
    if (Object.hasOwn(body, "draft")) {
      if (preview || !from.work || body.draft !== true) return { status: 400, body: apiError("org-skill-invalid", { why: "Invalid draft request." }) };
      const pkg = await readShare(client, from.work, skill, deps.library.held());
      if ("code" in pkg) return refused(pkg);
      const warnings = reviewWarnings(pkg.files);
      if (body.digest === undefined) return { status: 200, body: { preview: pkg, warnings } };
      if (body.digest !== pkg.digest) return { status: 409, body: apiError("org-skill-invalid", { why: "The draft changed. Preview the current files first." }) };
      const note = bodyNote !== undefined && bodyNote.trim() !== "" ? bodyNote : pkg.note;
      const result = deps.library.offer(pkg.slug, pkg.files, deps.by(), `box:${from.id}/draft/${skill}`, {
        ...(note !== undefined ? { note } : {}),
      });
      if (!result.ok) return refused(result);
      deps.log(`organisation skills: ${deps.by()} offered draft ${result.offer.id}`);
      return { status: 200, body: { offer: offerView(result.offer), warnings } };
    }
    const read = await readBoxSkill(client, `${from.skills}/${skill}`);
    if (typeof read === "string") return { status: 400, body: apiError("org-skill-invalid", { why: `${skill} could not be read from ${from.name}: ${read}` }) };
    const localSlug = /^[a-z0-9][a-z0-9._-]*$/.test(skill) ? skill : slugFor(read);
    if (preview || Object.hasOwn(body, "digest")) {
      const refusal = publishRefusal(localSlug, read, deps.library.held());
      if (refusal) return refused(refusal);
      const digest = digestOf(read);
      if (preview) {
        const { name, description } = parseSkillFile(read[SKILL_FILENAME] ?? "").meta;
        return { status: 200, body: { digest, name, description, files: read, warnings: reviewWarnings(read) } };
      }
      if (body.digest !== digest) return { status: 409, body: apiError("org-skill-invalid", { why: "Files changed. Preview again." }) };
    }
    const result = deps.library.offer(localSlug, read, deps.by(), `box:${from.id}/${skill}`, {
      ...(bodyNote !== undefined ? { note: bodyNote } : {}),
    });
    if (!result.ok) return refused(result);
    deps.log(`organisation skills: ${deps.by()} offered ${result.offer.slug} (${result.offer.id}) from ${from.name}`);
    // The member hears what the Admin will hear of where its install goes: a warning, never a refusal.
    return { status: 200, body: { offer: offerView(result.offer), warnings: reviewWarnings(read) } };
  }
  if (route === "POST /api/org-skills/offers/decide") {
    const decision = body.decision === "approved" || body.decision === "declined" ? body.decision : undefined;
    if (decision === undefined) return { status: 400, body: apiError("memory-review-decision") };
    const result = deps.library.decideOffer(String(body.id ?? ""), decision, deps.by(), typeof body.reason === "string" ? body.reason : "");
    if (!result.ok) return refused(result);
    const safe = offerView(result.offer);
    deps.log(`organisation skills: ${deps.by()} ${decision} the offer ${safe.id} (${safe.slug}) from ${safe.by}`);
    deps.tell(safe.by, { decision, name: safe.name, ...(safe.reason !== undefined ? { reason: safe.reason } : {}) });
    return { status: 200, body: { ...view(), offer: safe } };
  }
  if (route === "POST /api/org-skills/publish") {
    let files: SkillFiles | undefined;
    let source = "upload";
    const skill = typeof body.skill === "string" ? body.skill : "";
    if (typeof body.box === "string") {
      const from = deps.boxes().find(box => box.id === body.box);
      const client = from === undefined ? undefined : deps.box(from.id);
      if (from === undefined || client === undefined || !/^[A-Za-z0-9._-]+$/.test(skill) || skill.startsWith(".")) return { status: 404, body: apiError("org-skill-box") };
      const read = await readBoxSkill(client, `${from.skills}/${skill}`);
      if (typeof read === "string") return { status: 400, body: apiError("org-skill-invalid", { why: `${skill} could not be read from ${from.name}: ${read}` }) };
      files = read;
      source = `box:${from.id}/${skill}`;
    } else if (body.template !== undefined) {
      const parsed = parseTemplate(body.template);
      if ("problem" in parsed) return { status: 400, body: apiError("org-skill-invalid", { why: parsed.problem }) };
      const found = parsed.template.skills.find(entry => entry.slug === skill || entry.name === skill);
      if (found === undefined) return { status: 400, body: apiError("org-skill-invalid", { why: `the template has no skill ${skill}; it has ${parsed.template.skills.map(entry => entry.slug).join(", ") || "none"}` }) };
      files = found.files;
      source = `template:${parsed.template.profile.name}`;
    } else if (typeof body.files === "object" && body.files !== null && !Array.isArray(body.files)) {
      files = Object.fromEntries(Object.entries(body.files as Record<string, unknown>).map(([path, text]) => [path, String(text)]));
    }
    if (files === undefined) return { status: 400, body: apiError("org-skill-source") };
    // The name it is published under: the one given, else the skill's place of origin, else its own name.
    const name = slug !== "" ? slug : source === "upload" ? slugFor(files) : skill !== "" && /^[a-z0-9][a-z0-9._-]*$/.test(skill) ? skill : slugFor(files);
    const result = deps.library.publish(name, files, deps.by(), source, undefined, {
      ...(bodyNote !== undefined ? { note: bodyNote } : {}),
    });
    if (!result.ok) return refused(result);
    deps.log(`organisation skills: ${deps.by()} published ${name} v${result.skill.version} (${parseSkillFile(files[SKILL_FILENAME] ?? "").meta.name ?? name}) from ${source}`);
    // Said to the Admin with the publish: where its install looks to be outside what a box keeps (never a refusal).
    return { status: 200, body: { ...view(), published: result.skill.slug, warnings: reviewWarnings(files) } };
  }
  if (route === "POST /api/org-skills/rollback") {
    const targetVersion = Number(body.version);
    const reason = typeof body.reason === "string" ? body.reason : "";
    const prep = deps.library.prepareRollback(slug, targetVersion, reason);
    if (!prep.ok) return refused(prep);
    if (deps.record !== undefined) {
      const denied = unrecorded(deps.record, {
        act: "org-skill.rollback",
        subject: slug,
        before: `v${prep.currentVersion}`,
        after: `v${prep.nextVersion}`,
        fromVersion: `v${targetVersion}`,
        ...(prep.note !== undefined ? { reason: prep.note } : {}),
      });
      if (denied !== undefined) return denied;
    }
    const result = deps.library.rollback(slug, targetVersion, deps.by(), reason);
    if (!result.ok) return refused(result);
    deps.log(`organisation skills: ${deps.by()} rolled back ${slug} to v${targetVersion} (now v${result.skill.version})`);
    return { status: 200, body: { ...view(), rolledBack: slug, version: result.skill.version, fromVersion: targetVersion } };
  }
  if (route === "POST /api/org-skills/withdraw") {
    const result = deps.library.withdraw(slug, deps.by());
    if (!result.ok) return refused(result);
    deps.log(`organisation skills: ${deps.by()} withdrew ${slug}`);
    return { status: 200, body: view() };
  }
  if (route === "POST /api/org-skills/require") {
    const result = deps.library.require(slug, body.required === true, deps.by());
    if (!result.ok) return refused(result);
    deps.log(`organisation skills: ${deps.by()} marked ${slug} ${body.required === true ? "required" : "not required"}`);
    return { status: 200, body: view() };
  }
  if (route === "POST /api/org-skills/sync") {
    // "Look again": every connected box is read and put right, which is also how drift is looked for.
    await Promise.all(deps.sync.status().filter(box => box.state !== "offline").map(box => deps.sync.syncBox(box.boxId, "full", { waitForRunning: true })));
    return { status: 200, body: view() };
  }
  return { status: 404, body: apiError("route-unknown", { route }) };
}

/**
 * How often every connected box is looked at: a glance at one that was current (one request), a
 * full sync of one that was not. A minute: connecting and publishing sync at once, so the sweep is
 * for what those missed, and at three hundred boxes it is five small requests a second on average.
 */
const SWEEP_MS = 60_000;

/** The library under `home`, attached to the running host and kept in step with its boxes: what the server starts once. */
export function startOrgSkills(input: {
  home: string; host: OrgSkillsHost; mode: () => InstallationMode; held: () => ReadonlyMap<string, string>; log: (line: string) => void;
  nameOf: (principalId: string) => string;
} & ConsentDeps): Pick<OrgSkillRouteDeps, "library" | "sync" | "setup" | "mayConsent" | "boxName" | "boxOwnerName"> & { check: (boxId: string) => Promise<void>; answers: Pick<OrgSkillSetup, "handedOver"> } {
  const library = new OrgSkills(input.home, { mode: input.mode, held: input.held });
  const mayConsent = consentRule(input);
  const { sync, setup, check, residence } = attachOrgSkills(input.host, library, input.log, { setupLedger: join(input.home, ORG_SKILL_SETUP_LEDGER), mayConsent, nameOf: input.nameOf });
  setInterval(() => { void sync.syncDue(); }, SWEEP_MS).unref();
  residence.watch();
  void sync.syncDue();
  const boxName = (boxId: string) => input.box(boxId)?.name ?? boxId;
  const boxOwnerName = (boxId: string) => {
    const members = input.box(boxId)?.members;
    return Array.isArray(members) && members.length === 1 ? input.nameOf(members[0]!) : boxName(boxId);
  };
  return { library, sync, setup, mayConsent, boxName, boxOwnerName, check, answers: setup };
}

/**
 * Who may agree to what an organisation skill runs in a box (decided 2026-11-28): for a personal
 * box — one member — that member and nobody else, an Admin included; for a box several people
 * share, an Admin who may enter it, since an Admin's yes is the organisation's own decision there.
 */
export interface ConsentDeps {
  box: (boxId: string) => (BoxEntry & { members: "everyone" | string[] }) | undefined;
  resolve: (principalId: string) => string;
  isAdmin: (principalId: string) => boolean;
  mayEnter: (box: BoxEntry, principalId: string) => boolean;
}

export function consentRule(deps: ConsentDeps): (boxId: string, principalId: string) => boolean {
  return (boxId, principalId) => {
    const box = deps.box(boxId);
    if (box === undefined) return false;
    const who = deps.resolve(principalId);
    if (Array.isArray(box.members) && box.members.length === 1) return box.members[0] === who;
    return deps.isAdmin(who) && deps.mayEnter(box, who);
  };
}
