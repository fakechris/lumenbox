/**
 * "Always allow" by pattern, for a command on this computer (INV-2394, Chris's decision 6 of
 * 2026-11-30): the words a standing rule covers, and whether a command is covered by them.
 *
 * A prefix is the host's, never the agent's or the person's free text. It is offered only for a
 * command the host can split into plain words — no shell metacharacter anywhere, so nothing after
 * the words can chain, substitute or redirect — and it is the program and its subcommand
 * (`npm test`, `git status`), so it never ends inside an argument. A command matches a prefix rule
 * only when, split the same way, it is plain and starts with exactly those words. `npm test; rm -rf x`
 * is not plain, so it is never covered; it asks, and can be allowed by its exact text only.
 *
 * Programs that run whatever their next word says (a shell, an interpreter's `-c`, `env`, `sudo`,
 * `xargs`) are offered no prefix: their second word is not a subcommand but a program or code.
 */

/** Anything that lets a shell do more than run one program with literal words. */
const SHELL_SYNTAX = /[;&|`$<>(){}[\]\\*?~!#'"\n\r\t]/;

/** A plain word: letters, digits and the punctuation of paths and versions. */
const PLAIN_WORD = /^[A-Za-z0-9._@%+,:/=-]+$/;

/** Programs whose next word is another program or code, never a subcommand. */
const RUNS_ANYTHING = new Set([
  "sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh", "env", "sudo", "doas", "su", "xargs", "eval", "exec", "command", "builtin",
  "nohup", "time", "timeout", "nice", "watch", "osascript", "open", "find", "ssh", "script", "caffeinate", "arch", "unbuffer",
]);

/** The command's words, when it is plain: one program and literal arguments, nothing a shell would interpret. */
export function plainWords(command: string): string[] | undefined {
  const text = command.trim();
  if (text === "" || SHELL_SYNTAX.test(text)) return undefined;
  const words = text.split(/ +/);
  // `NAME=value program` sets a variable for the program: the first word is never an assignment.
  if (words[0]!.includes("=")) return undefined;
  return words.every(word => PLAIN_WORD.test(word)) ? words : undefined;
}

/**
 * The words a pattern rule would cover for this command — the program and its subcommand — or
 * undefined when only the exact text can be allowed.
 */
export function commandPrefix(command: string): string[] | undefined {
  const words = plainWords(command);
  if (words === undefined || words.length < 2) return undefined;
  const [program, subcommand] = words as [string, string];
  const name = program.slice(program.lastIndexOf("/") + 1);
  if (RUNS_ANYTHING.has(name) || subcommand.startsWith("-")) return undefined;
  return [program, subcommand];
}

/** Whether a rule for `prefix` covers `command`: plain, and its first words are exactly those. */
export function prefixCovers(prefix: readonly string[], command: string): boolean {
  if (prefix.length === 0) return false;
  const words = plainWords(command);
  return words !== undefined && words.length >= prefix.length && prefix.every((word, index) => words[index] === word);
}
