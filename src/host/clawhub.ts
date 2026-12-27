/** Public, read-only ClawHub adapter. Never run an installer or follow registry-supplied URLs. */
import { createHash } from "node:crypto";
import { guardedFetch } from "../egress/outbound.ts";
import { IMPORT_MAX_FILE_BYTES, IMPORT_MAX_FILES, IMPORT_MAX_TOTAL_BYTES, importProposal } from "./skill-import.ts";
import type { TeachProposal } from "./teach-drafts.ts";

const api = "https://clawhub.ai/api/v1/";
const read = async (path: string, maxBytes: number) => {
  const answer = await guardedFetch(api + path, { method: "GET", timeoutMs: 12_000, maxBytes, noRedirects: true });
  if (answer.status !== 200) throw new Error("ClawHub HTTP " + answer.status + (answer.status === 429 ? " — try later" : ""));
  return answer.text();
};

type Read = typeof read;
const safePart = (text: unknown): text is string => typeof text === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/.test(text);
type Hit = { owner: string; slug: string; name: string; summary: string; url: string };
const link = (owner: string, slug: string) => "https://clawhub.ai/" + owner + "/skills/" + slug;
const cache = new Map<string, { expires: number; hits: Hit[] }>();

export async function searchClawHub(query: string, get: Read = read): Promise<Hit[]> {
  const q = query.trim();
  if (!q || q.length > 120) throw new Error("Enter 1–120 characters");
  const cached = cache.get(q);
  if (get === read && cached && cached.expires > Date.now()) return cached.hits;
  const path = "search?limit=10&nonSuspiciousOnly=true&q=" + encodeURIComponent(q);
  const { results } = JSON.parse(await get(path, 1024 * 1024));
  if (!Array.isArray(results)) throw new Error("Invalid ClawHub results");
  const hits: Hit[] = [];
  for (const row of results.slice(0, 10)) {
    const owner = row?.ownerHandle ?? row?.owner?.handle, slug = row?.slug;
    if (!safePart(owner) || !safePart(slug) || row.native?.skill?.isSuspicious) continue;
    hits.push({ owner, slug, name: String(row.displayName || slug).slice(0, 120), summary: String(row.summary ?? "").slice(0, 350), url: link(owner, slug) });
  }
  if (get === read) {
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    cache.set(q, { hits, expires: Date.now() + 60_000 });
  }
  return hits;
}

/** Resolve once, then pin all reads to the same publisher, version and file digests.
 * A partial translation or a binary cannot be reviewed as a complete teaching draft. */
export async function clawHubProposal(input: { owner: string; slug: string; boxId: string; agentId: string }, get: Read = read): Promise<TeachProposal> {
  const { owner, slug, boxId, agentId } = input;
  if (!safePart(owner) || !safePart(slug)) throw new Error("Choose a ClawHub publisher and skill");
  const start = Date.now();
  const base = "skills/" + slug, by = "?owner=" + owner;
  const info = JSON.parse(await get(base + by, 1024 * 1024));
  const version = info.latestVersion?.version;
  if (info.owner?.handle !== owner || info.skill?.slug !== slug || !safePart(version)) throw new Error("ClawHub identity or version changed. Search again.");
  const manifest = JSON.parse(await get(base + "/versions/" + version + by, 1024 * 1024));
  const release = manifest.version;
  if (manifest.skill?.slug !== slug || release?.version !== version || release.security?.status !== "clean" ||
      info.skill.isSuspicious || info.moderation?.isSuspicious || info.moderation?.isMalwareBlocked) {
    throw new Error("ClawHub has no clean scan for this release. Review the publisher page.");
  }
  const entries = release.files;
  if (!Array.isArray(entries) || !entries.length || entries.length > IMPORT_MAX_FILES) throw new Error("Unsupported file count");
  const files = new Map<string, string>();
  let bytes = 0;
  for (const { path, size, sha256 } of entries) {
    if (typeof path !== "string" || !/^[a-z0-9_-][a-z0-9._-]*(\/[a-z0-9_-][a-z0-9._-]*)*$/i.test(path) || path.length > 256 ||
        /\/SKILL\.md$|^(operation\.json|publication\.json|CARD\.md|__proto__)$/i.test(path) || files.has(path.toLowerCase()) ||
        !Number.isSafeInteger(size) || size < 0 || size > IMPORT_MAX_FILE_BYTES || bytes + size > IMPORT_MAX_TOTAL_BYTES || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error("Unsupported file path, size or digest");
    }
    bytes += size;
    files.set(path.toLowerCase(), path);
  }
  if (files.get("skill.md") !== "SKILL.md") throw new Error("Missing SKILL.md");
  files.clear();
  for (const { path, size, sha256 } of entries) {
    if (Date.now() - start > 45_000) throw new Error("ClawHub timed out. Try again.");
    const text = await get(base + "/file" + by + "&version=" + version + "&path=" + encodeURIComponent(path), IMPORT_MAX_FILE_BYTES);
    if (text.includes("\0") || Buffer.byteLength(text) !== size || createHash("sha256").update(text).digest("hex") !== sha256) {
      throw new Error("Invalid text or file digest for " + path);
    }
    files.set(path, text);
  }
  const from = link(owner, slug) + "@" + version;
  const result = importProposal({ dir: from, files, skipped: [] }, { boxId, agentId, from });
  if ("refused" in result) throw new Error(result.refused);
  const proposal = result.proposal;
  if (Object.keys(proposal.files ?? {}).length + 1 !== files.size || proposal.unknownTools?.length) {
    throw new Error("Unsupported helper or tool. Review the publisher page.");
  }
  return proposal;
}
