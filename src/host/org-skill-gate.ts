/**
 * What an organisation skill's set-up is held to before every box carries it (INV-2747, docs/122),
 * and what the Admin and the member who offers it read of it.
 *
 * A check can delegate to a CLI or query remote state. Text can prompt a review,
 * but cannot establish durability. The box runs the check after a rebuild.
 * - **Said plainly** (`setupSummary`): what it installs and with which line, where its program and
 *   its state go as its lines name them, who signs in to what, and what each check decides.
 */

import { setupWarnings, TOOLS_VARIABLE, WORK_VARIABLE } from "./org-skill-setup.ts";
import type { SkillFiles } from "./org-skills.ts";
import { parseSkillFile, SKILL_FILENAME, type SkillSetup, skillSetupFrom } from "./skills.ts";

const VOLUME = new RegExp(`\\$\\{?(${WORK_VARIABLE}|${TOOLS_VARIABLE})(?![A-Za-z0-9_])`);
/** `~/.config`, the other place a rebuild keeps (docs/12 §1), however the home is spelled. */
const CONFIG = /(~|\$HOME|\$\{HOME\}|\/home\/box)\/\.config(?:\/|(?![\w.-]))/;

function setupOf(files: SkillFiles): SkillSetup | undefined {
  const read = skillSetupFrom("", parseSkillFile(files[SKILL_FILENAME] ?? "").meta);
  return "problem" in read ? undefined : read.setup;
}

/** Whether a check line looks at the volume or runs something of the skill's own directory, where the line runs. */
function looksAtKeptPlace(line: string, files: SkillFiles): boolean {
  if (VOLUME.test(line) || CONFIG.test(line)) return true;
  return line.split(/[\s;&|()<>`]+/).map(token => token.replace(/^["']+|["']+$/g, "")).some(token =>
    (token !== SKILL_FILENAME && files[token.replace(/^\.\//, "")] !== undefined) ||
    (!/^[/~$-]/.test(token) && !token.split("/").includes("..") && !token.includes("://") && !token.includes("=") && (token.startsWith("./") || /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]*[A-Za-z0-9_-]$/.test(token))));
}

/** First opaque check, for review only. */
export function unkeptCheck(files: SkillFiles): string | undefined {
  const setup = setupOf(files);
  const checks: [string, string | undefined][] = [["installed:", setup?.install?.check], ["signed_in:", setup?.signIn?.check]];
  for (const [key, line] of checks) if (line !== undefined && !looksAtKeptPlace(line, files)) return `${key} ${line}`;
  return undefined;
}

export function reviewWarnings(files: SkillFiles): string[] {
  const warnings = setupWarnings(files);
  if (unkeptCheck(files)) warnings.push("Verify the setup check after a sandbox rebuild. Its command does not establish where the program or login is stored.");
  return warnings;
}

/** A skill's set-up as the Admin and the member read it before it is published. */
export interface SetupSummary {
  install?: { run: string; check: string };
  signIn?: { name: string; start: string; check: string };
  /** Where its lines put a program: `$LUMENBOX_TOOLS/bin/<name>`. */
  programs: string[];
  /** Where its lines keep state: on the volume or in `~/.config`. */
  state: string[];
  /** The state directory every line is given, whatever the lines name. */
  stateDir: string;
}

/** What a skill's set-up does, from its frontmatter lines and the scripts they run; undefined when it declares none. */
export function setupSummary(slug: string, files: SkillFiles): SetupSummary | undefined {
  const setup = setupOf(files);
  if (setup === undefined) return undefined;
  const lines = [setup.install?.run, setup.install?.check, setup.signIn?.start, setup.signIn?.check].filter((line): line is string => line !== undefined);
  const scripts = Object.keys(files).filter(path => path !== SKILL_FILENAME && lines.some(line => line.includes(path))).map(path => files[path]!);
  const programs = new Set<string>(), state = new Set<string>();
  const named = /(\$\{?(?:LUMENBOX_TOOLS|LUMENBOX_WORK)\}?|~\/\.config|\$HOME\/\.config)(\/[A-Za-z0-9._/-]+)/g;
  for (const text of [...lines, ...scripts]) {
    for (const [, root, rest] of text.matchAll(named)) {
      const path = `${root!.replace(/[{}]/g, "").replace("$HOME", "~")}${rest!.replace(/\/+$/, "")}`;
      if (path.startsWith(`$${TOOLS_VARIABLE}/bin/`)) programs.add(path.split("/").slice(0, 3).join("/"));
      else if (/^(\$LUMENBOX_TOOLS\/state|~\/\.config)\/[^/]/.test(path)) state.add(path.split("/").slice(0, 3).join("/"));
      else if (path.startsWith(`$${WORK_VARIABLE}/`)) state.add(path);
    }
  }
  return { ...setup, programs: [...programs], state: [...state], stateDir: `$${TOOLS_VARIABLE}/state/${slug}` };
}
