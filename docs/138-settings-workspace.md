<!-- doc: 138-settings-workspace
     title: The Settings workspace: shell, pane anatomy, placement and figure honesty
     family: spec
     status: current
     domain: settings-workspace
     updated: 2026-12-25
-->
# The Settings workspace: shell, pane anatomy, placement and figure honesty

[docs/92](92-web-ui.md) defines the visual tokens and the rebuilt page's conversation-first rule. This specification governs the **Settings workspace** (`src/web/next-settings-workspace-ui.ts`, `src/web/next-settings-ui.ts` and `src/web/next-set-*-ui.ts`) so that every Settings pane — starting with **System** and extending pane by pane across General, Connectors & Capabilities, Security & Controls, Organisation Governance, and System & Operations — shares one structural shell, one card and row grammar, one placement rule, and one data-definition contract.

## 1. One two-column workspace shell

1. **No orphan Settings views.** Every pane reached from the Settings navigation renders inside `.settings-shell`:
   - Left column (`.settings-nav`, `236px`, sticky): grouped navigation with `.settings-group-title` and `.settings-item[aria-current="page"]`.
   - Right column (`.settings-stage`, `minmax(0, 1fr)`, up to `1120px` shell width): the active pane's stage header, optional sub-tab bar, and section cards.
   - Below `860px`, `.settings-shell` collapses to a single column with a horizontal wrapping `.settings-nav` above `.settings-stage`.
2. **Consistent exit and shortcuts.** `⌘,` (`Ctrl+,`) toggles Settings from any view; `Esc` (when no modal, drawer or text field holds focus) and the stage header's *Back to chat* button return to `settings.returnView`. Deep-linking to `?view=system` or `?view=settings&pane=<key>` renders inside the same `.settings-shell` and highlights *Settings* in the global left sidebar.

## 2. Stage and card anatomy

Every pane's `.settings-stage` is composed strictly from five primitives — never naked `.list` blocks mixed with `.setting` cards of different widths:

1. **Stage header (`.settings-stage-head`)**:
   - One `<h2>` (`18px`, weight `600`) naming the pane, one `<p>` (`13px`, `--muted`) stating what a person comes here to do or verify, and the *Back to chat* action on the right.
   - The first card inside `.settings-stage` must not repeat the stage header's title and description.
2. **Sub-navigation bar (`.settings-subtabs`, optional)**:
   - Used when one pane holds 2–4 distinct operational lenses (for example, *Audit* switching between the administration ledger and sandbox command/window streams, or *System* switching between overview/events and global execution governance).
   - Never bury a multi-tab workspace or a multi-step table inside a `<details class="fold">` at the bottom of an unrelated pane.
3. **Section card (`.setting`)**:
   - Fills the stage column (`max-width: none` inside `.settings-stage`; `background: var(--surface)`; `border: 1px solid var(--border)`; `border-radius: 12px`; `padding: 16px 18px`).
   - Opens with `.setting-head` (section title `h2.group`, optional count or status chip, and optional section-level action on the right) followed by an optional `.guidance` / `.why` one-line scope note.
4. **Paired gateway grid (`.settings-grid-2`)**:
   - Two equal cards side by side (`grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px`, stacking below `680px`) for sibling summaries or report gateways (such as **Usage** beside **Health**).
   - A gateway card shows at least one live summary figure from the destination's own source, one sentence stating what that report covers (and what its sibling covers instead), and one clear button opening the full report. Never render a `640px` card that holds only a heading and a button.
5. **Key-value rows (`.fact`) and multi-line item rows (`.setting-item` / `.event-row`)**:
   - `.fact` is for single-fact key/value pairs (`tabular-nums` on figures, hairline top border). Do not repeat the same fact (such as server build or sandbox version) across two cards in the same pane.
   - Multi-line records (exceptions, intake events, audit acts, skill drafts) use `.setting-row` / `.event-row` inside `.setting`: `align-items: flex-start`, natural text wrapping (`white-space: normal; overflow-wrap: anywhere`), metadata chips and action buttons aligned cleanly without horizontal clipping, and any expandable `<details>` payload spanning full width below the summary line.
   - Do not write inline layout styles (`style="width:…;padding:…"`). Shared layout classes live in `NEXT_SETTINGS_WORKSPACE_CSS`.

## 3. Placement rules (what belongs where)

Settings configures capabilities, governance and installation operations. Features must live where the person's mental model and role authorization expect them:

| Capability kind | Where it lives | Never in |
|---|---|---|
| **Daily cross-agent tools** authorized by `mayReadAgent` (e.g. *Search every conversation*, `GET /api/history/search`) | Global sidebar (`data-nav="search"`, `⌘K` / `Ctrl+K`) so every authorized person can reach it | An Admin-only Settings pane or a collapsed `<details>` fold |
| **Capability lifecycle & review** (e.g. *Teaching drafts* learned from a desktop handover, `GET /api/teaching-drafts`) | That capability's own Settings pane (**Settings → Skills**) | The bottom of **Settings → System** |
| **Audit ledgers** — administration acts (`GET /api/audit`) and sandbox command/window streams (`GET /api/xwatchdog/events`) | Together under **Settings → Audit**, separated by explicit ledger sub-tabs naming what each ledger records | Split across two panes under the same word *Audit* |
| **System runtime & operations** — component/protocol versions, Usage & Health gateways, open runtime exceptions, external event intake ledger, and global work/archive governance | **Settings → System** (Admin / Owner) | Scattered across naked lists and ad-hoc folds |
| **Internal system work records** (`records=internal` and `POST /api/tasks/archive`) | **Work → System work** and the **Execution & archive governance** view in **Settings → System**, sharing one count explanation | Separate competing cards reporting unexplained totals |

## 4. Figure honesty and data-definition consistency

1. **Same word, same definition (同词同口径).** Two surfaces that label a figure with the same word must read the same projection or state the difference beside the figure:
   - Today's token usage on **Settings → System** reads `/api/usage-report` for today's browser-timezone window (`isUse` calls, total input = fresh + cache read + cache write, plus output and cache hit rate), matching the **Usage** report opened from the same card ([docs/135](135-usage-attribution.md)).
   - **Usage** ([docs/135](135-usage-attribution.md)) measures *where tokens and cost went* (all `isUse` model calls, including upkeep `aside` calls and `unmetered_delegate` markers). **Health** ([docs/136](136-health-figures.md)) measures *how work went* (turn endings, turn and first-text latency, tool failure rates, human wait times, and every `schedules.jsonl` routine run including `noop` and `skipped` windows, excluding `aside` upkeep calls from first-text latency). Their gateway cards in **Settings → System** state this boundary explicitly.
2. **Never display a `limit` as a total.** A query capped at `limit=30` (`GET /api/event-ledger?limit=30` or `open.slice(0, 30)`) must not render `Events · 30` as if 30 were the whole ledger. Show the true open/total count when known, or mark a paged window (`Latest 30` + *Load more* when `more` is true).
3. **Failed reads never masquerade as empty states.** Keep `null` / error states distinct from `[]`, and tell the person when a ledger could not be read.
4. **Explain subset counts.** Where all internal records (`records=internal`), unfinished internal work (`open=1`), and archivable ended records (`/api/tasks/archive`, excluding live dependencies and work roots) appear together, name each count for what it is so the numbers never appear contradictory.

## 5. Pane-by-pane migration checklist

When refactoring any Settings pane onto this specification:

1. Ensure the pane renders inside `.settings-shell` with a registered `SETTINGS_PANES` entry and no duplicate heading in its first `.setting` card.
2. Replace naked `.list` containers, ad-hoc inline styles, and overloaded `<details>` folds with `.setting`, `.setting-head`, `.settings-grid-2`, `.settings-subtabs`, `.fact`, and `.setting-row`.
3. Audit every API read on the pane against sibling panes and reports for figure consistency, timezone alignment, and honest `limit`/`more` disclosure.
4. Verify light and dark themes, wide (`1440px`) and narrow (`390px` / `768px`) viewports, and both `zh` and `en` locales in a real browser (`scripts/ui-shot.mjs` / `npm run test:layout`).
