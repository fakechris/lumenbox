/**
 * The basic-catalog functions a card may call on the page (INV-1280): formatting, checks, logic
 * and, so a slider or a field can drive a number without a round trip through the agent,
 * arithmetic and comparison (INV-3341). They run as expressions in the renderer over the card's
 * own data; no code the agent writes runs anywhere. `openUrl` is left out — a card does not
 * open links by itself; the person does (docs/79). Shared by the host's validator and the
 * page's catalog so they agree by construction.
 */
export const SHOW_UI_FUNCTIONS: readonly string[] = [
  "required", "regex", "length", "numeric", "email",
  "formatString", "formatNumber", "formatCurrency", "formatDate", "pluralize",
  "and", "or", "not",
  // web_core 0.9 still ships these four and four comparisons beside the spec's list; it marks them
  // deprecated for its 1.0 catalog. The version is pinned (docs/79 §8); an upgrade that drops them
  // fails show-ui.test.ts, and then they are defined here instead.
  "add", "subtract", "multiply", "divide",
  "equals", "not_equals", "greater_than", "less_than",
];
