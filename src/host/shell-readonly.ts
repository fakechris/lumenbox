import { plainWords } from "./command-prefix.ts";

/** Card hint only. Neither the binary nor its side effects can be verified from text.
 * Keep ordinary inspection examples recognizable, with no attempt to parse shell programs. */
export function looksLikeInspection(command: string): boolean {
  const words = plainWords(command);
  if (!words) return false;
  const [program, subcommand, ...args] = words;
  if (program === "git") return subcommand === "status" && !args.length;
  return program === "ls" || program === "cat";
}
