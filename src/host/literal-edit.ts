import { outboundRedactor } from "./redact-outbound.ts";
import { redactLine } from "./audit-export.ts";

type Held = { heldValues(): ReadonlyMap<string, string> };

/** Match against a complete file. A second match can start inside the first one. */
export function literalEdit(path: string, source: string, oldText: string, newText: string, vault?: Held): { content: string } | { error: string } {
  if (!oldText) throw new Error("literalEdit requires a non-empty search string");
  const start = source.indexOf(oldText);
  if (start < 0) {
    return {
      error: `That text does not appear in ${path}. It must match exactly, including whitespace and indentation — read the file and copy the lines rather than retyping them.` + nearLine(source, oldText, vault),
    };
  }
  if (source.indexOf(oldText, start + 1) >= 0) {
    const count = countMatches(source, oldText, start);
    return {
      error: `That text appears ${count} times in ${path}, so it does not say which one you meant. Nothing was written. Include the surrounding lines until it is unique.`,
    };
  }
  if (oldText === newText) return { error: "The replacement is identical to the original text. Nothing was written." };
  // Dollar sequences in the replacement belong to the file, never to String.replace.
  return { content: source.slice(0, start) + newText + source.slice(start + oldText.length) };
}

// Count even overlapping occurrences in linear time. Restarting indexOf at every
// match repeatedly compares the entire needle on long runs of the same text.
function countMatches(source: string, needle: string, start: number): number {
  const prefix = new Uint32Array(needle.length);
  for (let i = 1, matched = 0; i < needle.length; i++) {
    while (matched && needle[i] !== needle[matched]) matched = prefix[matched - 1]!;
    if (needle[i] === needle[matched]) matched++;
    prefix[i] = matched;
  }
  let count = 0;
  for (let i = start, matched = 0; i < source.length; i++) {
    while (matched && source[i] !== needle[matched]) matched = prefix[matched - 1]!;
    if (source[i] === needle[matched]) matched++;
    if (matched === needle.length) {
      count++;
      matched = prefix[matched - 1]!;
    }
  }
  return count;
}

// Check whole inputs before splitting lines. A clipped secret can evade redaction.
function safe(vault: Held | undefined, ...inputs: string[]) {
  if (inputs.some(s => s.length > 128_000)) return false;
  const held = vault?.heldValues() ?? new Map<string, string>();
  const mask = outboundRedactor(held);
  return inputs.every(s => mask(s) === s && redactLine(s, held).text === s &&
    ![...held.values()].some(value => value && s.includes(value)));
}

function nearLine(source: string, oldText: string, vault?: Held) {
  try {
    if (!oldText.trim() || /[\r\n]/.test(oldText) || oldText.length > 240 || !safe(vault, source)) return "";
    const lines = source.split(/\r?\n/);
    const target = oldText.trim();
    let match = -1;
    for (const [i, line] of lines.entries()) {
      if (line.trim() !== target) continue;
      if (match !== -1 || line.length > 240) return "";
      match = i;
    }
    return match < 0 ? "" : `\n?${match + 1} ${lines[match]}`;
  } catch { return ""; }
}

export function editReceipt(path: string, before: string, after: string, vault?: Held) {
  const a = before.split("\n"), b = after.split("\n"), delta = b.length - a.length;
  const receipt = `Edited ${path}` + (delta === 0 ? "." : ` (${delta > 0 ? "+" : ""}${delta} line${Math.abs(delta) === 1 ? "" : "s"}).`);
  try {
    if (!safe(vault, before, after)) return receipt;
    let start = 0, left = a.length, right = b.length;
    while (start < left && start < right && a[start] === b[start]) start++;
    while (left > start && right > start && a[left - 1] === b[right - 1]) { left--; right--; }
    if (left + right - 2 * start > 8) return receipt;
    const rows: string[] = [];
    for (const [sign, lines, end] of [["-", a, left], ["+", b, right]] as const) {
      for (let i = start; i < end; i++) {
        const line = lines[i]!;
        if (line.length > 240) return receipt;
        rows.push(`${sign}${i + 1} ${line.replace(/\r$/, "")}`);
      }
    }
    const note = rows.join("\n");
    return note && Buffer.byteLength(note) <= 1024 ? receipt + "\n" + note : receipt;
  } catch { return receipt; }
}
