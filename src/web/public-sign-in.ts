import { createHash } from "node:crypto";
import { brandMeta, escapeBrandHtml, productBrand } from "./brand.ts";
import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";

const css = `*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100svh;display:grid;place-items:center;padding:24px;background:#f5f7fa;color:#172539;
font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif}
main{width:min(100%,380px);padding:52px 40px 44px;text-align:center;background:#fff;border:1px solid #e7ebf0;border-radius:22px;box-shadow:0 12px 36px rgba(27,45,78,.06),0 2px 6px rgba(27,45,78,.02)}
h1{font-size:34px;line-height:1.2;font-weight:700;letter-spacing:-1.4px;overflow-wrap:anywhere;margin:0 0 36px}
img{display:block;margin:0 auto 16px;width:auto;max-width:100%;height:52px;object-fit:contain}
a{display:flex;align-items:center;justify-content:center;gap:9px;min-height:50px;padding:12px 16px;border-radius:12px;background:#135ed8;color:white;text-decoration:none;font-size:16px;line-height:1.4;font-weight:600}
a:hover{background:#0f51c0}a:active{background:#0c459e}a:focus-visible{outline:3px solid #73adff;outline-offset:4px}
svg{width:22px;height:22px;fill:currentColor;flex:none}
@media(max-width:480px){body{background:white}main{padding:28px 4px;border:0;box-shadow:none}}`;
const digest = createHash("sha256").update(css).digest("base64");
export const signInPolicy = "default-src 'none'; img-src data:; style-src 'sha256-" + digest +
  "'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const symbol = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
  '<path d="M3 2.2c0 0 10 1.7 16.4 4.1 1.4.5 1.6 1.3.9 2.7l-3.9 6.7h3.2L10 24l2-6.3H9.4l1.6-3.4c-2.8.1-4.8-1.3-5.6-3.8l7.3.9C7.3 9.6 5.1 8.3 4.5 6l8.7 2.1C7 5.9 4 5.2 3 2.2Z"/></svg>';

/** Publish only the configured identity and one same-origin action. */
export function signInPage(locale: Locale): string {
  const brand = productBrand();
  const logo = brand.logo ? `<img alt="" src="${brand.logo}">` : "";
  return `<!doctype html><html lang="${locale === "zh" ? "zh-CN" : "en"}"><head><meta charset="utf-8">` +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="robots" content="noindex,nofollow,noarchive,nosnippet">' +
    `<title>${escapeBrandHtml(brand.title)}</title>${brandMeta(brand)}<style>${css}</style></head>` +
    `<body><main>${logo}<h1>${escapeBrandHtml(brand.name)}</h1>` +
    `<a href="/enter">${symbol}${tr("page.public.dingtalk", locale)}</a></main></body></html>`;
}
