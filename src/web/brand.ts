/**
 * The product name on the sidebar and in the document title.
 *
 * An OEM installation points `AGENTBOX_BRAND_FILE` at a JSON file and restarts. The path is
 * the operator's: nothing is read from the state directory, so a leftover file cannot rename
 * an ordinary installation. Unset, the name stays LumenBox and the word is not a link.
 * The web server reads the file once, when it starts.
 */

import { dirname } from "node:path";
import { artwork } from "./artwork.ts";
import { readFileSync } from "node:fs";

export interface ProductBrand {
  /** The word in the sidebar. */
  name: string;
  /** The document title. The name, when the file omits it. */
  title: string;
  /** The letter in the mark. The name's first character, when the file omits it. */
  mark: string;
  /** Where the sidebar word links. Absent, the word is not a link. */
  href?: string;
  description?: string;
  logo?: string;
  favicon?: string;
}

export const DEFAULT_PRODUCT_BRAND: ProductBrand = {
  name: "LumenBox",
  title: "LumenBox",
  mark: "L",
};

const NAME_MAX = 80;
const TITLE_MAX = 120;
const MARK_MAX = 4;
const HREF_MAX = 500;

let installed: ProductBrand = DEFAULT_PRODUCT_BRAND;

/** What the pages draw. The default until `startWebServer` installs a file. */
export function productBrand(): ProductBrand {
  return installed;
}

export function installProductBrand(brand: ProductBrand): void {
  installed = brand;
}

/** `env.AGENTBOX_BRAND_FILE`, or the LumenBox default when that variable is unset. */
export function readProductBrand(env: NodeJS.ProcessEnv): ProductBrand {
  const file = env.AGENTBOX_BRAND_FILE?.trim() ?? "";
  if (file === "") return DEFAULT_PRODUCT_BRAND;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`brand file ${file} could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`brand file ${file} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return productBrandFromJson(parsed, dirname(file));
  } catch (error) {
    throw new Error(`brand file ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function productBrandFromJson(raw: unknown, dir?: string): ProductBrand {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("must be a JSON object");
  const obj = raw as Record<string, unknown>;
  const allowed = new Set(["name", "title", "mark", "href", "description", "logo", "favicon"]);
  for (const key of Object.keys(obj)) if (!allowed.has(key)) throw new Error(`unknown field ${key}`);
  const name = requiredText(obj.name, "name", NAME_MAX);
  const title = obj.title === undefined ? name : requiredText(obj.title, "title", TITLE_MAX);
  const mark = obj.mark === undefined ? firstCharacter(name) : requiredText(obj.mark, "mark", MARK_MAX);
  const href = obj.href === undefined ? undefined : httpUrl(obj.href);
  const description = obj.description === undefined ? undefined : requiredText(obj.description, "description", 300);
  const logo = artwork(dir, obj.logo, "logo");
  const favicon = artwork(dir, obj.favicon, "favicon");
  return { name, title, mark, ...(description && { description }), ...(logo && { logo }), ...(favicon && { favicon }), ...(href === undefined ? {} : { href }) };
}

function requiredText(value: unknown, key: string, max: number): string {
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  const text = value.trim();
  if (text === "" || text !== value) throw new Error(`${key} must be a non-empty string with no surrounding space`);
  if ([...text].length > max) throw new Error(`${key} is longer than ${max} characters`);
  if (hasControl(text)) throw new Error(`${key} must not contain a control character`);
  return text;
}

function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function firstCharacter(name: string): string {
  const first = [...name][0];
  if (first === undefined) throw new Error("name has no usable first character");
  return first;
}

function httpUrl(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) throw new Error("href must be an http(s) URL");
  if (value.length > HREF_MAX) throw new Error(`href is longer than ${HREF_MAX} characters`);
  if (hasControl(value)) throw new Error("href must not contain a control character");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("href must be an http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("href must be http or https");
  if (url.username !== "" || url.password !== "") throw new Error("href must not carry a username or password");
  return value;
}

export function escapeBrandHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The mark and the word. A link only when the file gave an href, and it opens beside the app. */
export function brandHomeHtml(brand: ProductBrand): string {
  const inner = (brand.logo
    ? `<img class="logo" width="28" height="28" alt="" style="object-fit:contain;background:transparent" src="${brand.logo}">`
    : `<span class="logo" aria-hidden="true">${escapeBrandHtml(brand.mark)}</span>`) +
    `<span class="brand-title">${escapeBrandHtml(brand.name)}</span>`;
  if (brand.href === undefined) return `<span class="brand-home">${inner}</span>`;
  const href = escapeBrandHtml(brand.href);
  return `<a class="brand-home" href="${href}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
}

/** The classic header's word, linked the same way, beside its own mark. */
export function brandNameHtml(brand: ProductBrand): string {
  const name = escapeBrandHtml(brand.name);
  if (brand.href === undefined) return name;
  return `<a class="brand-home" href="${escapeBrandHtml(brand.href)}" target="_blank" rel="noopener noreferrer">${name}</a>`;
}

/** The sign-in tab: the product name, then which page it is. The default stays "LumenBox — sign in". */
export function brandLoginTitle(brand: ProductBrand, locale: string): string {
  return locale === "zh" ? `${brand.title} — 登录` : `${brand.title} — sign in`;
}

/** The sign-in heading. The default stays "Sign in to LumenBox". */
export function brandSignInHeading(brand: ProductBrand, locale: string): string {
  return locale === "zh" ? `登录 ${brand.name}` : `Sign in to ${brand.name}`;
}

export function brandMeta(brand: ProductBrand): string {
  const name = escapeBrandHtml(brand.name), title = escapeBrandHtml(brand.title);
  const description = escapeBrandHtml(brand.description ?? brand.title);
  const icon = brand.favicon ?? brand.logo ?? "data:,";
  return `<meta name="application-name" content="${name}"><meta name="description" content="${description}">` +
    `<meta property="og:site_name" content="${name}"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}">` +
    `<link rel="icon" href="${icon}">`;
}
