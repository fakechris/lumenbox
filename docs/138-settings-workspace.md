<!-- doc: 138-settings-workspace
     title: The Settings workspace: design system, IA, components, terminology and figure honesty
     family: spec
     status: current
     domain: settings-workspace
     updated: 2027-01-02
-->
# The Settings workspace: design system, IA, components, terminology and figure honesty

[docs/92](92-web-ui.md) defines the page's colour/type/space tokens and the rebuilt page's
conversation-first rule. [docs/glossary](glossary.md) owns the controlled vocabulary across the
product. This specification is the complete design guideline for the **Settings workspace**
(`src/web/next-settings-workspace-ui.ts`, `src/web/next-settings-ui.ts`, `src/web/next-system-ui.ts`
and `src/web/next-set-*-ui.ts`): its information architecture, visual guidance, component usage
rules, ASD-STE100 terminology rules for Settings copy, placement rules, and figure-honesty contract.

## 1. Design principles

1. **Calm by default, deep on demand.** Everyday controls (primary model, effort level, connected
   apps, installed skills, personal profile, standing approvals) sit at the top of their pane with
   clear defaults. Complex, high-risk, or raw operational surfaces (fallback cooldowns, raw audit
   ledgers, external event intake, execution/archive governance, host process diagnostics, legacy
   host execution) live in dedicated sub-tabs or under **Settings → System** — never mixed into an
   everyday form and never buried inside multi-section `<details class="fold">` accordions.
2. **One concept, one home.** Every capability has a single authoritative pane matching the user's
   mental model. Cross-links are allowed only when a subordinate view points to the authoritative
   owner (for example, per-agent secret grants pointing to **Secrets**); never duplicate the same
   settings form or dead placeholder card in two panes.
3. **Truthful state over decorative fullness.** Never render a hardcoded "Unavailable" placeholder
   card, a fake `0` count after a failed API read, or a capped `limit` presented as a total.
4. **Role-honest navigation.** Regular organisation members (`driver`) see only panes and sub-tabs
   they can read or change. Admin-only governance tabs and controls stay hidden rather than rendered
   as dead forms.

## 2. Information architecture and mental-model groups

Settings uses one two-column shell (`.settings-shell`) with five fixed navigation groups ordered
from personal everyday choices to installation-wide operations:

| Group (`data-settings-group`) | English / Chinese | Panes (`SETTINGS_PANES` key) | Mental model |
|---|---|---|---|
| `general` | General / 通用 | `mine` (Mine / 我的), `model` (Model / 模型), `memory` (Memory / 记忆), `organisations` (Organisations / 组织, app only) | Personal profile, primary model & unattended effort level, memory, and connected organisations |
| `connectors` | Integrations & capabilities / 扩展与集成 | `doors` (Channels / 渠道 — Apps & MCP + Chat channels), `skills` (Skills / 技能), `boxes` (Sandboxes / 沙盒), `machine` (This computer / 本机) | External apps/MCP servers, IM chat channels, reusable skills & teaching drafts, sandboxes, and local folder access |
| `security` | Security & permissions / 安全与权限 | `vault` (Secrets / 凭据与密钥), `supervision` (Supervision / 监督 — Permissions & guardrails, Watchdog & runs, Judge calibration) | Stored credentials, default approval mode, standing grants, watchdog and model-judge calibration |
| `org` | Organisation / 组织治理 | `organisation` (Organisation / 本组织), `topology` (People and sandboxes / 成员与沙盒), `team` (Team / 团队), `guests` (Guests / 访客), `audit` (Audit / 审计) | Organisation setup, member-sandbox-machine map, roster & limits, guest desk, and audit ledgers. On a single-machine installation, `team` and `audit` fold under `security`. |
| `system` | System & operations / 系统与运维 | `system` (System / 系统 — Overview & reports, Event intake, Governance & diagnostics) | Runtime & protocol versions, Usage & Health gateways, open exceptions, event intake ledger, execution/archive governance, and host process diagnostics |

### Sub-tab conventions per pane

When a pane holds 2–4 distinct operational lenses, separate them with `.settings-subtabs` directly
below `.settings-stage-head`:

- **Mine (`mine`)**: *About me* · *Phones & devices* · *Notifications* (Admin) · *API & MCP tokens* · *Approvals & skills*. A viewer has one thing here, the phones signed in as them, and no sub-tabs
- **Model (`model`)**: *Primary model & search* (includes Unattended work / Effort level for Admins) · *Fallbacks & rests* · *Rules & judge*
- **Memory (`memory`)**: *Agent memories* · *Knowledge review* · *Organisation knowledge*
- **Channels (`doors`)**: *Apps & MCP* · *Chat channels*
- **Skills (`skills`)**: *Installed skills* · *Shared catalog* · *Teaching drafts* (Admin, with pending badge) · *Org library* (Admin)
- **Sandboxes (`boxes`)**: *Overview & devices* · *Environment & network* (Admin) · *Quotas & nodes* (Admin, when organisation or enrolled nodes exist)
- **Supervision (`supervision`)**: *Permissions & guardrails* · *Watchdog & runs* (Admin) · *Judge calibration* (Admin)
- **Team (`team`)**: *Members & invites* · *Scopes & tokens* · *Budgets & policies* · *Skills & integrations*
- **Guests (`guests`)**: *Answering policy* · *Knowledge base* · *Review & audit log*
- **Audit (`audit`)**: *Administration ledger* · *Sandbox commands & windows*
- **System (`system`)**: *Overview & reports* · *Event intake* · *Governance & diagnostics*

## 3. Shell and visual guidance

1. **Shell geometry (`.settings-shell`)**:
   - Left rail (`.settings-nav`): `212px`, sticky (`top: 0`), `1px solid var(--border)` right divider, `gap: 10px` between groups.
   - Stage column (`.settings-stage`): `minmax(0, 1fr)`, total shell `max-width: 1120px`, `gap: 12px` between stage header, sub-tabs, and section cards.
   - Breakpoints: below `860px`, `.settings-shell` collapses to a single column with a horizontal wrapping `.settings-nav` above `.settings-stage`; below `680px`, `.settings-grid-2` stacks to one column.
2. **Typography and numeric hierarchy**:
   - Stage title (`h2` in `.settings-stage-head`): `18px`, weight `600`.
   - Section card title (`h2.group` in `.setting-head`): `15px`, weight `600`, `--text`.
   - Nav items and primary copy: `13.5px`; helper copy (`.why`, `.guidance`): `12.5px`–`13px`, `--muted` / `--soft`.
   - Group labels (`.settings-group-title`) and badges (`.chip`, `.subtab-badge`): `11px`–`11.5px`, weight `600`.
   - All counts, percentages, latencies, token totals, and timestamps use `font-variant-numeric: tabular-nums`.
3. **Surface and contrast rhythm**:
   - Stage sections (`.settings-stage > .setting`) sit cleanly separated by hairline `1px solid var(--border)` dividers with zero double-boxing.
   - Nested interactive items (`.gateway-card`, `.gov-subcard`, `.person-row`, `.skill-card`, `.vault-card`, `.dev-card`, `.topo-card`, `.sup-run-card`, `.calib-item`, `.memory-item-card`) use `background: var(--surface)`, `border: 1px solid var(--border)`, `border-radius: 12px`.
   - Secondary inset panels (`.invite-panel`, `.audit-summary`, `.perm-detail`) use `background: var(--bg)` to create clear visual depth in both light and dark themes.
4. **Token-first CSS architecture (theme & style tuning)**:
   - Every Settings component consumes semantic `--set-*` tokens declared at `:root` in `NEXT_SETTINGS_WORKSPACE_CSS` (shell geometry `--set-shell-max` / `--set-nav-w` / `--set-shell-gap`, spacing `--set-stage-gap` / `--set-card-gap` / `--set-card-pad` / `--set-card-pad-lg` / `--set-inset-pad`, radii `--set-radius-card` / `--set-radius-inset` / `--set-radius-control` / `--set-radius-pill`, surface & border aliases `--set-surface-card` / `--set-surface-inset` / `--set-surface-track` / `--set-border-card` / `--set-border-strong` / `--set-shadow-card`, and type scale `--set-fs-stage` through `--set-fs-kpi`).
   - Do not hardcode light/dark palette overrides or raw pixel radii/paddings inside individual `next-set-*-ui.ts` stylesheets; restyling or density tuning must work by overriding `--set-*` and core palette tokens in one place.
5. **Shortcuts, quick filter, and exit**:
   - `⌘,` (`Ctrl+,`) toggles Settings from any view; `⌘F` (`Ctrl+F`) inside Settings focuses the sidebar filter (`[data-settings-filter="1"]`) to match panes by title or description; `Esc` clears an active filter first, then returns to `settings.returnView` when no modal, drawer or input holds focus.
   - Deep-linking to `?view=system` or `?view=settings&pane=<key>` renders inside `.settings-shell` and highlights *Settings* in the global left sidebar.
   - A rarely used or legacy `<details class="fold">` stays collapsed by default and opens automatically when a saved value inside it is non-default (for example, custom effort limits or legacy host execution).

## 4. Component usage specification

Every pane's `.settings-stage` is built strictly from these canonical primitives in `NEXT_SETTINGS_WORKSPACE_CSS`:

| Need | Canonical component | Rule / anti-pattern |
|---|---|---|
| Pane title & scope | `.settings-stage-head` (`h2` + `p` + *Back to chat*) | The first `.setting` card must not repeat the stage title and description. |
| Lens switching (2–4 views) | `.settings-subtabs` + `button.seg[aria-pressed]` (+ optional `.subtab-badge`) | Never replace sub-tabs with a multi-section `<details class="fold">` or ad-hoc `.doors-tabs` / `.topo-tabs`. |
| Section container | `section.setting` + `.setting-head` (`.setting-head-left` with `h2.group` + `.chip`, optional right action) | Never leave naked buttons or `.list` blocks outside `.setting`. |
| Paired report gateways | `.settings-grid-2` › `.gateway-card` (`.gateway-head`, `.gateway-kpi`, `.gateway-meta`, `.gateway-scope`, `.gateway-foot`) | Must carry a live figure from the destination's own API and state its scope boundary. Never render an empty heading+button card. |
| Single-fact key/value | `.fact` | Do not repeat the same fact across two cards in one pane. |
| Multi-line records | `.setting-list` › `.setting-row` / `.event-row` / `.exception-row` / domain card | `align-items: flex-start`, natural wrapping (`white-space: normal; overflow-wrap: anywhere`), no horizontal clipping. |
| Form fields | `.fields` (auto-fit grid) or `.settings-grid-2` + `labelled()` | No inline `style="width:…;padding:…;gap:…"`. |
| Status & count indicators | `.chip` (neutral), `.chip.done` (ok/enabled), `.chip.need` (attention/pending), `.chip.stuck` (error/failed) | Use semantic classes, never raw inline colours. |
| Actions | `.act-primary` (at most one primary per section), `.act` (secondary), `.act-danger` (two-step confirmation for destructive/budget-spending actions) | Destructive actions confirm in place; never use `prompt()` or `alert()`. |
| Read failure | `p.setting-error` | Keep `null`/error distinct from `[]`. Never show `0` counts or an empty-state message when a read failed. |
| Legacy / high-risk single option | Collapsed `<details class="fold">` for one small secondary option (e.g. custom effort numbers, legacy host execution, destructive reset) | Never wrap an entire multi-card admin section in `<details class="fold">`. |

## 5. Placement rules (what belongs where)

| Capability kind | Authoritative home | Never in |
|---|---|---|
| **Daily cross-agent tools** (`mayReadAgent`, e.g. *Search every conversation*) | Global sidebar (`data-nav="search"`, `⌘K` / `Ctrl+K`) | An Admin-only Settings pane or a collapsed `<details>` fold |
| **Unattended work / Effort level** (`/api/long-work`) | **Settings → Model → Primary model & search** (Admin) | Conditionally rendered only when `settings.pane === ""` |
| **Apps, OAuth connectors & custom MCP** (`/api/apps`, `/api/connectors`) | **Settings → Channels → Apps & MCP** | Mixed with chat-channel credentials |
| **IM chat channels** (Feishu, DingTalk, Telegram, contacts, knocks) | **Settings → Channels → Chat channels** | Buried inside an open `<details>` fold |
| **Skills, org skill library & teaching drafts** (`/api/skills/health`, `/api/org-skills`, `/api/teaching-drafts`) | **Settings → Skills** (sub-tabs: Installed, Shared catalog, Teaching drafts, Org library); an organisation's library and drafts are the console's **Organisation skills** and **Skill drafts** | The bottom of **Settings → System** |
| **Sandboxes, devices, network & quotas** (`/api/boxes`, `/api/browser-sites`, `/api/quotas`, `/api/nodes`) | **Settings → Sandboxes** (sub-tabs: Overview & devices, Environment & network, Quotas & nodes) | Hardcoded unavailable placeholder cards or host process diagnostics |
| **Everyday credentials & API keys** (`/api/secure-store`) | **Settings → Secrets** | Duplicated without cross-link |
| **Audit ledgers** (`/api/audit`, `/api/xwatchdog/events`) | **Settings → Audit** (sub-tabs: Administration ledger, Sandbox commands & windows); in an organisation the console's **Audit** and **Sandbox activity** pages | Split across two panes under the same word *Audit* |
| **System runtime, Usage/Health gateways, exceptions, event intake, execution/archive governance & host diagnostics** | **Settings → System** (sub-tabs: Overview & reports, Event intake, Governance & diagnostics); on an organisation the console's **System** page | Scattered across Sandboxes or naked lists |

### 5.1 On an organisation: Settings is about me, the console is about the organisation

Anything that changes another person's work, or everybody's, is in the admin console (`/admin`,
[docs/111 §5](111-organisation-administration.md)) and only there. An Admin's Settings holds the same
kind of things a member's does: their own. Its navigation ends with **Admin console**, and its filter
also finds the console's pages by name. An old address (`?view=system`, `pane=team`, …) opens the page
that has the thing now. A personal installation has no console and keeps everything in Settings.

| Thing | Console page (`/admin#…`) | What Settings keeps |
|---|---|---|
| Name of the organisation that phones show | Organisation (`organisation`), with how many people it reaches | The name, read only, beside one's own phones |
| Public address, Feishu or DingTalk sign-in app, company directory, phone QR code | Sign-in and directory (`identity`) | Which agent answers *me*. Who answers in each channel is on the console's Channels & contacts |
| Organisation credentials, service tokens, every token anybody holds | Secrets and tokens (`credentials`) | One's own credentials and personal tokens |
| Skill drafts waiting for review | Skill drafts (`drafts`), counted on Requests | One's own skills and submissions |
| Everyone's standing approvals and website logins | Supervision (`supervision`) → Everyone's approvals | One's own, and the default approval choice |
| Versions, usage, health, exceptions, stopping and archiving work | System (`system`) | Nothing |
| Team sandboxes, nodes and quotas | Environment & nodes (`resources`), Sandbox quotas (`quotas`) | One's own sandboxes; a Team sandbox one may use is on the Sandboxes page |
| People, sandboxes and machines | People and sandboxes (`topology`) | The same view, for a member, without other people's private sandboxes |
| Recent alerts and the budgets behind them | Usage and budgets (`budget`) and Invitations & access (`access`) | Mine → Notifications: which alerts reach *me*. Nobody sets another Admin's (`/api/me/alerts`) |

Put the number of people or sandboxes an action reaches beside the action, and name them before it is done.

The sentence under a pane's title says what its reader can do there. A pane whose contents are fewer in an
organisation has its own sentence for it (`orgAbout` in `settings-registry.ts`), so a member never reads about
quotas or people waiting for access, and a personal installation never reads about an organisation.

## 6. Controlled terminology (ASD-STE100 alignment)

All Settings titles, sub-tabs, labels, and descriptions follow [docs/glossary](glossary.md) and
ASD-STE100 simplified technical writing rules:

1. **One concept, one word.** Use the approved bilingual pair everywhere; never mix English
   technical nouns (`agent`, `provider`, `key`, `token`, `app`, `box`) into Chinese UI copy except
   for proper protocol/product names (`MCP`, `OAuth`, `API`, `SSH`, `Kubernetes`, `LumenBox`).
2. **Short, scannable navigation labels.** Pane titles fit cleanly in the `212px` rail: 1–2 words
   in English, 2–5 characters in Chinese.
3. **Active voice and plain statements.** State what the person can do or verify in one sentence of
   at most 25 words; put the action before the reason.
4. **Canonical Settings terms**:

| Concept | English | Chinese | Avoid in UI copy |
|---|---|---|---|
| Agent | agent | 智能体 | bot, worker, expert, 机器人, 成员 (for agent), agent (in zh) |
| Sandbox | sandbox | 沙盒 | box, computer, 盒子, 电脑, 箱子 |
| Local machine | this computer | 本机 | 宿主, 宿主机, 电脑 |
| Model provider | provider | 模型供应商 | provider (in zh) |
| API / provider key | key / API key | 密钥 / 接口密钥 | key (in zh) |
| Token | token / personal token / service token | 令牌 / 个人令牌 / 服务令牌 | token (in zh) |
| Desktop application | app / desktop app | 应用 / 桌面应用 | app (in zh) |
| Credential vault | Secrets | 凭据与密钥 | 密码与密钥保险箱 (too long for rail) |
| Organisation map | People and sandboxes | 成员与沙盒 | Topology, 资源拓扑, 拓扑 |
| OAuth / app integration | connector / Apps & MCP | 连接器 / 应用与 MCP | door, 一道门 |

## 7. Figure honesty and data-definition consistency

1. **Same word, same definition (同词同口径).** Two surfaces that label a figure with the same word
   must read the same projection or state the difference beside the figure:
   - Today's token usage on **Settings → System** reads `/api/usage-report` for today's
     browser-timezone window (`isUse` calls, total input = fresh + cache read + cache write, plus
     output and cache hit rate), matching the **Usage** report ([docs/135](135-usage-attribution.md)).
   - **Usage** ([docs/135](135-usage-attribution.md)) measures *where tokens and cost went*.
     **Health** ([docs/136](136-health-figures.md)) measures *how work went* (turn endings,
     latency, tool failure rates, human wait times, and routine runs). Their gateway cards in
     **Settings → System** state this boundary explicitly.
2. **Never display a `limit` as a total.** A query capped at `limit=30` (`GET /api/event-ledger?limit=30`
   or `open.slice(0, 30)`) must show the true open/total count when known, or mark a paged window
   (`Latest 30` + *Load more* when `more` is true).
3. **Failed reads never masquerade as empty states or zeros.** Keep `null` / error states distinct
   from `[]` and render `.setting-error` instead of fake `0` summary cards (for example on
   Permissions, People and sandboxes, Vault, Skills, or System).
4. **Explain subset counts.** Where all internal records (`records=internal`), unfinished internal
   work (`open=1`), and archivable ended records (`/api/tasks/archive`) appear together, name each
   count for what it is so the numbers never appear contradictory.

## 8. Verification checklist

1. Every Settings pane renders inside `.settings-shell` with a registered `SETTINGS_PANES` entry
   and no duplicate heading in its first `.setting` card.
2. No naked `.list` blocks, no inline layout styles (`src/web/ui-style.test.ts`), no multi-section
   `<details class="fold">` wrappers, and no dead placeholder cards.
3. All `SETTINGS_PANES` titles/descriptions and i18n copy conform to §6 and `docs/glossary.md`,
   with `docs/manual/reference-settings.md` and `.zh.md` regenerated.
4. Unit tests cover sub-tab switching, error states, figure honesty, and deep-link routing; layout
   and `npm run check` pass cleanly.
