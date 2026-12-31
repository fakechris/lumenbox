import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Only use a sibling file chosen by the operator. Never serve the directory or
// interpolate SVG markup into HTML. The browser receives an image data URI.
export function artwork(dir: string | undefined, value: unknown, field: string): string | undefined {
  if (value === undefined) return;
  const bad = () => new Error(field + " must be a local PNG or static SVG beside the brand file (up to 128 KiB)");
  if (!dir || typeof value !== "string" || !/^[\p{L}\p{N}_-][\p{L}\p{N}._ -]*\.(png|svg)$/iu.test(value)) throw bad();
  const file = join(dir, value);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > 131072) throw bad();
  const bytes = readFileSync(file);
  const png = value.toLowerCase().endsWith(".png");
  if (png) {
    if (bytes.length < 45 || bytes.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452"
        || bytes.toString("hex", bytes.length - 12) !== "0000000049454e44ae426082") throw bad();
    for (const offset of [16, 20]) {
      const size = bytes.readUInt32BE(offset);
      if (size < 1 || size > 4096) throw bad();
    }
  } else {
    const svg = bytes.toString("utf8").trim().replace(/^<\?xml[^?]*\?>\s*/, "");
    if (!/^<svg[\s>]/.test(svg) || !/<\/svg>$/.test(svg) ||
        /<!DOCTYPE|<!ENTITY|<\?|<(?:[\w-]+:)?(?:script|foreignObject|image|iframe|a|style|use|animate\w*|set)\b|\son\w+\s*=|href\s*=|@import|url\s*\(\s*[^#]/i.test(svg)) throw bad();
  }
  return "data:image/" + (png ? "png" : "svg+xml") + ";base64," + bytes.toString("base64");
}
