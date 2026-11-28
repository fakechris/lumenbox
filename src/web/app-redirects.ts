/**
 * The https addresses an app receives its sign-in code on (docs/110 §4.4, INV-2332): `AGENTBOX_APP_REDIRECTS`,
 * read in src/config.ts and parsed here. Each is a verified app link — an iOS Universal Link, an Android App Link
 * with `autoVerify` — on a domain that serves the app's apple-app-site-association and assetlinks.json, so only
 * that app can open it. A web address nobody registered would let a page collect the code instead
 * (device-sign-in.ts `isAppRedirect`); with nothing registered, no https address is accepted.
 *
 * Comma-separated. Each is `https://host[:port]/path`, with no query (the server adds `code` and `state`), no
 * fragment and no user name; it is compared after URL parsing, so the scheme's and the host's case and a
 * default port do not matter, and everything else must be the same.
 */

export interface AppRedirects {
  /** Each address registered, as `new URL(…).href` writes it. */
  addresses: ReadonlySet<string>;
  /** The entries that cannot be one, and why: they are left out, and the installation says so when it starts. */
  refused: readonly string[];
}

/** The registered app links in `raw`, normalised, and the entries refused. Unset or blank: none. */
export function parseAppRedirects(raw: string | undefined): AppRedirects {
  const addresses = new Set<string>(), refused: string[] = [];
  for (const entry of (raw ?? "").split(",").map(part => part.trim()).filter(part => part !== "")) {
    const why = problemOf(entry);
    if (typeof why === "string") refused.push(`AGENTBOX_APP_REDIRECTS: ${entry} is left out: ${why}`);
    else addresses.add(why.href);
  }
  return { addresses, refused };
}

function problemOf(entry: string): URL | string {
  let url: URL;
  try { url = new URL(entry); } catch { return "not an address"; }
  if (url.protocol !== "https:") return "an app link is https://";
  if (url.username !== "" || url.password !== "") return "no user name or password";
  // `?` and `#` are looked for in what was written: `https://a/cb?` parses to an empty query, and is still not the address.
  if (entry.includes("?")) return "no query: the code and state are added to it";
  if (entry.includes("#")) return "no fragment";
  return url;
}
