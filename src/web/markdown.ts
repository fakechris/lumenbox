/**
 * Markdown rendering for the chat feed.
 *
 * This started as a hand-written renderer, which was the wrong shape for the problem.
 * Markdown is a large spec with a long tail — tables, nested emphasis, reference
 * links, loose lists — and every gap in a hand-rolled version shows up as an agent's
 * answer rendered wrong. markdown-it covers the spec, and its renderer rules are the
 * hook that a diagram in a reply attaches to (next-diagram-ui.ts), which a bespoke parser never offers.
 *
 * The safety property lives in the options rather than in a sanitizer. With
 * html:false, raw HTML in the model's text is escaped instead of parsed, and
 * markdown-it's default link validation rejects javascript: and data: URLs. Nothing
 * untrusted is ever parsed as HTML, so there is no DOMPurify here and nothing to keep
 * in step with it.
 *
 * The browser build is served out of node_modules rather than from a CDN: the UI keeps
 * working with no network, and the version is pinned by package-lock instead of by
 * whatever a CDN answers with.
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The options the page runs with. Exported because they are the security boundary —
 * html:false is what makes model output inert — so they are worth testing rather than
 * trusting to a literal buried in a template.
 */
export const MARKDOWN_OPTIONS = {
  html: false,
  linkify: true,
  // Chat is written the way people type: a single newline is a line break.
  breaks: true,
};

/**
 * The browser bundle. The package's exports map hides the dist paths, so this goes
 * through the "browser" subpath; resolved with require semantics it yields the UMD
 * build, which is the one that defines window.markdownit.
 */
export const VENDOR_MARKDOWN_IT = "markdown-it/browser";

/**
 * Absolute path to a vendored browser build, for the server to read and serve.
 *
 * AGENTBOX_VENDOR_DIR first, because the box has no node_modules: when the host runs
 * inside the box image it is a single bundled file, and the browser build is copied in
 * beside it. Source and npm builds resolve the package instead.
 */
export function vendorPath(): string {
  const dir = process.env.AGENTBOX_VENDOR_DIR;
  if (dir) {
    const copied = join(dir, "markdown-it.js");
    if (existsSync(copied)) return copied;
  }
  const bundled = fileURLToPath(new URL("./markdown-it.js", import.meta.url));
  if (existsSync(bundled)) return bundled;
  return createRequire(import.meta.url).resolve(VENDOR_MARKDOWN_IT);
}

// The standalone hostd has no node_modules. Serve both browser builds in the same cached response.
declare const KATEX_BROWSER: string;
export function markdownBundle(): Buffer {
  const katex = typeof KATEX_BROWSER !== "undefined" ? KATEX_BROWSER :
    readFileSync(createRequire(import.meta.url).resolve("katex/dist/katex.min.js"), "utf8");
  return Buffer.concat([readFileSync(vendorPath()), Buffer.from("\n;" + katex)]);
}

/**
 * The ShowUI bundle (docs/79): built from src/ by `npm run build:vendor` into vendor/,
 * not resolved from node_modules. Same precedence as the Markdown build — the box's
 * copy first, then the one beside the bundle (the image ships it at
 * /opt/hostd/vendor/a2ui.js, next to hostd.mjs, and a server started without
 * AGENTBOX_VENDOR_DIR — the Kubernetes organisation deployment — must still find it),
 * then the repository's. Returned whether or not it exists, so the caller's read says
 * what is missing. `moduleUrl` is this module's URL; a test passes a bundle's.
 */
export function a2uiPath(moduleUrl: string = import.meta.url): string {
  const dir = process.env.AGENTBOX_VENDOR_DIR;
  if (dir) {
    const copied = join(dir, "a2ui.js");
    if (existsSync(copied)) return copied;
  }
  const bundled = fileURLToPath(new URL("./vendor/a2ui.js", moduleUrl));
  if (existsSync(bundled)) return bundled;
  return fileURLToPath(new URL("../../vendor/a2ui.js", moduleUrl));
}
