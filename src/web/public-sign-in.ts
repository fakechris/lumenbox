import { createHash } from "node:crypto";
import { brandMeta, escapeBrandHtml, productBrand } from "./brand.ts";
import type { Locale } from "../i18n/locale.ts";
import { SYSTEM_BASE, LUMEN_TYPE, LUMEN_BRAND, LUMEN_ACTIONS } from "./lumen-theme.ts";
import { tr } from "../i18n/messages.ts";

const css = SYSTEM_BASE + LUMEN_TYPE + LUMEN_BRAND + LUMEN_ACTIONS + `
body { display: grid; place-items: center; height: auto; min-height: 100vh; min-height: 100svh; padding: 24px; }
main { width: min(100%, 280px); min-width: 0; }
.brand { justify-content: center; padding: 0; gap: 11px; margin: 0 0 28px; font-size: 25px; }
h1 { margin: 0; font: inherit; overflow-wrap: anywhere; line-height: 1.25; }
h2 { margin: 0; font-size: 19px; text-align: center; }
p { margin: 12px 0 24px; font-size: 15px; line-height: 1.6; color: var(--soft); }
.brand .logo { width: 36px; height: 36px; border-radius: 9px; flex: none; font-size: 18px; }
.brand img { max-width: 40%; height: 36px; object-fit: contain; }
.act-primary { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 48px; font-size: 15px; text-decoration: none; }
.act-primary:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
svg { width: 20px; height: 20px; fill: currentColor; flex: none; }
`;
const digest = createHash("sha256").update(css).digest("base64");
export const signInPolicy = "default-src 'none'; img-src data:; style-src 'sha256-" + digest +
  "'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const symbol = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
  '<path d="M3 2.2c0 0 10 1.7 16.4 4.1 1.4.5 1.6 1.3.9 2.7l-3.9 6.7h3.2L10 24l2-6.3H9.4l1.6-3.4c-2.8.1-4.8-1.3-5.6-3.8l7.3.9C7.3 9.6 5.1 8.3 4.5 6l8.7 2.1C7 5.9 4 5.2 3 2.2Z"/></svg>';

/** Publish only the configured identity and one same-origin action. */
export function signInPage(locale: Locale, receipt?: "asked"): string {
  const brand = productBrand();
  const status = receipt ? `<h2>${tr("page.public.pending", locale)}</h2><p>${tr("page.asked.how", locale)}</p>` : "";
  const action = tr(receipt ? "page.asked.again" : "page.public.dingtalk", locale);
  const logo = brand.logo ? `<img alt="" src="${brand.logo}">`
    : `<span class="logo" aria-hidden="true">${escapeBrandHtml(brand.mark)}</span>`;
  return `<!doctype html><html lang="${locale === "zh" ? "zh-CN" : "en"}"><head><meta charset="utf-8">` +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="robots" content="noindex,nofollow,noarchive,nosnippet">' +
    `<title>${escapeBrandHtml(brand.title)}</title>${brandMeta(brand)}<style>${css}</style></head>` +
    `<body><main><div class="brand">${logo}<h1>${escapeBrandHtml(brand.name)}</h1></div>` +
    `${status}<a class="act-primary" href="/enter">${symbol}${action}</a></main></body></html>`;
}
