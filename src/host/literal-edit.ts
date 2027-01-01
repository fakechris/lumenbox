/** Match against a complete file. A second match can start inside the first one. */
export function literalEdit(path: string, source: string, oldText: string, newText: string): { content: string } | { error: string } {
  if (!oldText) throw new Error("literalEdit requires a non-empty search string");
  const start = source.indexOf(oldText);
  if (start < 0) {
    return {
      error: `That text does not appear in ${path}. It must match exactly, including whitespace and indentation — read the file and copy the lines rather than retyping them.`,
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
