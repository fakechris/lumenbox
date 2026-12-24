/**
 * The tool definitions as one stable string, for the `tools` segment of the prompt fingerprint
 * (INV-782). Sorted by name and with every object's keys sorted, so the digest answers "is this
 * the same tool set" and not "were they assembled in the same order".
 */
export function toolsFingerprintOf<T extends { name: string }>(tools: readonly T[]): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value as Record<string, unknown>)
              .sort()
              .map(key => [key, canonical((value as Record<string, unknown>)[key])])
          )
        : value;
  return JSON.stringify([...tools].sort((a, b) => a.name.localeCompare(b.name)).map(canonical));
}
