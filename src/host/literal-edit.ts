/** Match against a complete file. A second match can start inside the first one. */
export function literalEdit(path: string, source: string, oldText: string, newText: string): { content: string } | { error: string } {
  if (!oldText) throw new Error("literalEdit requires a non-empty search string");
  const start = source.indexOf(oldText);
  if (start < 0) {
    return {
      error: `That text does not appear in ${path}. It must match exactly, including whitespace and indentation — read the file and copy the lines rather than retyping them.`,
    };
  }
  let count = 1;
  for (let at = source.indexOf(oldText, start + 1); at >= 0; at = source.indexOf(oldText, at + 1)) count++;
  if (count > 1) {
    return {
      error: `That text appears ${count} times in ${path}, so it does not say which one you meant. Nothing was written. Include the surrounding lines until it is unique.`,
    };
  }
  if (oldText === newText) return { error: "The replacement is identical to the original text. Nothing was written." };
  // Dollar sequences in the replacement belong to the file, never to String.replace.
  return { content: source.slice(0, start) + newText + source.slice(start + oldText.length) };
}
