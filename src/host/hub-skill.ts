import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { catalogDataDir, hubSkillSlugs } from "./catalog.ts";

/** Copies a vendored skill-hub package into the box, helpers included. */
export async function seedHubSkill(
  box: {
    uploadFile: (path: string, base64: string) => Promise<unknown>;
    exec: (
      command: string,
      options?: { timeoutMs?: number; actor?: string }
    ) => Promise<unknown>;
  },
  slug: string, dir: string
): Promise<void> {
  if (!hubSkillSlugs().includes(slug)) throw new Error("Unknown bundled skill");
  const root = join(catalogDataDir(), "skills", slug);
  const files = listFiles(root).sort((a, b) => Number(a.rel === "SKILL.md") - Number(b.rel === "SKILL.md"));
  const dirs = new Set(files.map(file => dirname(`${dir}/${slug}/${file.rel}`)));
  await box.exec(`mkdir -p ${[...dirs].join(" ")}`, {
    timeoutMs: 15_000,
    actor: "host:starter-skills",
  });
  for (const file of files) {
    await box.uploadFile(
      `${dir}/${slug}/${file.rel}`,
      readFileSync(file.abs).toString("base64")
    );
  }
}

function listFiles(root: string): { rel: string; abs: string }[] {
  const out: { rel: string; abs: string }[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else out.push({ rel: relative(root, abs).split("\\").join("/"), abs });
    }
  };
  walk(root);
  return out;
}
