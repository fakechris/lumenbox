<!-- doc: 114-architecture-assessment-2026-11-29
     title: Architecture assessment, 2026-11-29: where the code departs from seven engineering properties
     family: decision
     status: current
     updated: 2026-11-29
-->
# Architecture assessment, 2026-11-29: where the code departs from seven engineering properties

Chris asked, while the overview ([docs/113](113-system-overview.md)) was being written, for an
assessment to a high standard of where the code departs from seven properties. The seven are
single source of truth, canonical implementation, deep modules, high cohesion with low coupling,
locality of change, deletion over accumulation, and enforceable architecture. This page records
what was found at `origin/main` on 2026-11-29 (`ff7b6dd2`). It is dated and is not rewritten: a
later assessment supersedes it. It fixes nothing and registers nothing. §9 lists the proposed work
for the orchestrator and Chris to decide on.

**How it was done.** Every finding names a file and line, or a command and what it printed. A
suspected duplication was confirmed by reading both sides. Line numbers are those at `ff7b6dd2`
and drift. Nothing read the live `~/.agentbox`. Where a departure is a deliberate trade-off, it is
said so, with the reason, rather than counted as a defect.

**The short answer.** This repository already enforces more of its architecture by machine than
most: four ratchets, an architecture guard with 18 rules, a generated document index, a surface
list and a vocabulary lint (§8). The costly departures are not hidden. They sit where a ratchet
counts the wrong thing or where a rewrite stopped half-way:

- two pages are live;
- one 6,900-line server file wires and implements routes;
- the line ratchet is being met by joining statements;
- "what waits on a person" is computed twice;
- the chat path answers approvals outside the shared function;
- credential handling is copied per store.

## 1. Single source of truth

**Strong.**
- `src/web/reach.ts` is the one answer to "what may this person read". The page (`reachOf` at
  `src/web/server.ts`, `const readable = reachOf(…)`) and the client API (`client-api/mount.ts`
  `reachOf: person => reachOf(…)`) both call it.
- `src/web/client-api/schema.ts` is the one declaration from which the route table, validation,
  OpenAPI (`docs/api/v1.openapi.json`) and `clients/contract/` are generated. `src/deprecations.ts` is
  the one deprecation list.
- `docs/INDEX.md` is generated, and one current spec owns each domain (`scripts/docs-lint.mjs`).

**Departures, by cost.**

1. **Two sources for "what waits on this person".**
   - `attentionFor` (`src/host/attention.ts`, wrapped by `decisionsFor` in `src/web/decisions.ts`)
     feeds the page's `GET /api/attention`, `/api/v1/inbox` and push (`noteInbox` in
     `src/web/client-api/mount.ts`).
   - `AgentFacts.awaitingFor` (`src/web/agent-facts.ts`, "What this agent waits on") counts only
     approvals, questions, spend pauses and conversation state, per agent and not per person. It
     feeds `/api/state` facts, and the Electron app's "needs you" notification reads those facts
     (`electron/attention-signals.cjs:49`).
   - Channels are told by a third, event-driven path to the last asker or the owner
     (`notifyApproval` in `src/channels/manager.ts`).
   - *Cost:* the dock can stay silent while the inbox and the phone show an outbox draft, a close
     proposal or a held routine. Anyone who can see a sandbox sees its agent "waiting", whoever the
     item is for.
   - *Smallest fix:* derive `awaiting` from `decisionsFor(…).mine` for the person the app belongs to.
   - *Enforce:* a guard rule that nothing outside `src/host/attention.ts` builds a needs-you item.
   - *Trade-off?* No.
2. **Documents that state one rule differently.** Corrected in the pull request that brings this
   page, where the document is a spec or a guide or the text is a code comment (§10). docs/110 is a
   decision and is not rewritten; its two stale statements are recorded here instead: §2's
   "bounded replay ring" for `/events` and §0/§5's "stateless" push gateway (it keeps device
   registrations in SQLite, `src/push-gateway/store.ts`, in memory unless given a file).
   - `/events` replay: docs/110 §2 says a 512-frame ring (`src/web/sse-replay.ts`). docs/106 §8.1,
     docs/05 §2.4.1 and the code (`src/web/client-api/sync.ts`, replay from `changes.after(last)`)
     say the change ledger.
   - Ledger count: docs/05 §2.4.1 says "twelve files" and `src/host/jsonl.ts` says "Eight"; the
     code declares 29 `LEDGER_KIND`s (`git grep -n "export const LEDGER_KIND" -- src`).
   - docs/111 §3 "three are compacted with archives" predates a dozen more `record` ledgers.
   - docs/106 §5 still says "Today (0.4.9) … R1–R4 and R6–R7 are not met" just above the
     paragraphs saying they now are.
   - docs/109 §3 says sandboxes are made "at activation (the default)"; the code's default is
     `never` unless the sandboxes are a cluster's (`personalBoxAt`, `src/host/auto-personal-box.ts`).
   - Code comments cite docs/109 for the relay and push (`src/mobile-relay/relay-server.ts:2`,
     `src/push-gateway/gateway-server.ts:2`); they mean docs/110.
   - *Cost:* a reader picks whichever they found first, which is the failure docs-lint exists for.
   - *Fix:* one edit per sentence.
   - *Enforce:* numbers are prose and cannot be fully checked. A docs-lint rule could refuse a count
     written in words next to `LEDGER_KIND`, and the doc reference in a header comment could be
     checked against the cited document's `domain`.
3. **The organisation's volume model is stated three ways.** `src/control/kube-box.ts` gives every
   sandbox three PVCs; docs/05 §1 lists the sandbox volumes as `work` and `config`; the person who
   owns the product believed two (INV-2339). docs/113 §3.2 now says it once. What the third volume
   costs is §2.7.
4. **The default port and container name are restated in scripts.** `scripts/ui-shot.mjs` writes
   `"agentbox-box"` and `:7777` literally, while `scripts/smoke.mjs` imports `DEFAULT_CONTAINER`
   from `src/box/docker.ts`; `src/cli.ts` repeats `http://127.0.0.1:7777` three times. *Cost:* low.

## 2. Canonical implementation

**Strong.**
- `KubeBoxes` (`src/control/kube-box.ts`) is the single home of "a sandbox is a pod" for both the
  control plane and the organisation, and says so in its header.
- `answerApproval` (`src/web/approval-answer.ts`) is shared by the page and `/api/v1`.
- `sendMessage` is shared by `POST /api/prompt` and `/api/v1` chat.
- `appendLine` / `appendLineDurably` (`src/host/jsonl.ts`) has 85 production call sites.
- The engine tool-name table (`src/host/engine-tools.ts`) replaced two copies.

**Departures, by cost.**

1. **Answering an approval from a chat bypasses `answerApproval`.**
   - The `answerApproval` dependency in `src/web/server.ts` calls `policy.grant` / `deny` with the
     decider `"channel"` and tells the person "Send the agent a message to have it retry".
   - The shared function records `user:<id>` and wakes the agent (the docs/41 §4 fix).
   - It also permits `always`, which `/api/v1` refuses.
   - *Cost:* the audit cannot say who approved from a chat, and the chat user waits on a turn that
     never comes.
   - Filed as **INV-2342** (a bug, on the way to docs/113).
   - *Enforce:* extend architecture-guard rule 3 (who may ask the gate) so that only
     `approval-answer.ts` calls `policy.grant` / `deny` from `src/web`.
2. **Two pages, both live and both maintained.**
   - `pageChoice` (`src/web/page-locale.ts`) serves the rebuilt page by default and the classic
     `APP_HTML` (`src/web/app-html.ts`, 7,394 lines) on `?ui=classic` or the cookie `lumen-ui`.
   - The rebuilt page links to it for the full task record (`next-panel-ui.ts`, `?ui=classic&once=1`).
   - Classic alone calls `/api/hooks`, `/api/reactions`, `/api/recordings` and `/api/catalog`, by a
     literal-path search; a dynamically built URL would be missed.
   - Since the switch on 2026-11-12 (`51fda82f`), 21 commits have touched `app-html.ts`, the last on
     2026-11-28 (`a201a13d`).
   - Fifteen modules (about 1,600 lines) are imported only by `app-html.ts`, plus `src/i18n/ui-app.ts`
     (654 lines).
   - *Cost:* every UI rule is written twice or the two drift. The largest file in the repository is
     kept alive for four features and one link.
   - *Smallest change:* move the task record and the four features into the rebuilt page, then
     delete classic (§6.1).
   - *Trade-off?* Keeping classic while those four features are missing is defensible; keeping it
     without a date is not.
3. **"Decide on work" has two paths over one store.**
   - `/api/v1` goes through `src/web/person-actions.ts` ("Each does what the page's own path does").
   - The page's inline routes in `src/web/server.ts` call `board.opposeClose` and the others
     directly.
   - *Fix:* the page routes call `person-actions.ts`.
4. **Row builders for one resource differ.**
   - Work: the page uses `taskBoardRecord`; `/api/v1` uses `workOf` (`client-api/work.ts`).
   - Agents: `/api/state` filters with `mayReadBox`; `/api/v1` filters `!fact.hidden && sight.agent`.
   - Ordering: the page's list route passes empty mine/theirs lists to `boardOrder`; `/api/v1`
     passes the person's.
   - The inline task filter at `GET /api/attention` restates `reach.ts`'s task rule
     (`task.assigneeId ? mayReadAgent(…) : task.requester === me?.id`).
   - *Trade-off:* `/api/v1` building documented resources from internal ones is the point of docs/106
     §4.1. The visibility and order rules should not differ, though.
5. **Credential handling is copied per store.**
   - The same `const hashOf = (token) => createHash("sha256").update(token, "utf8").digest("hex")`
     appears in `src/web/mcp-tokens.ts:63` and `src/web/device-credentials.ts:134`. Near-copies are in
     `invite-store.ts`, `device-sign-in.ts`, `src/box/connect-codes.ts`, `src/boxd/token-store.ts` and
     `src/host/bootstrap.ts`.
   - Prefixes (`lmbx_`, `lbxp_`, `lbxs_`, `lbxd_`, `lbxr_`, `lmbxhook_`) are literals in each file.
   - Sandbox tokens are `randomBytes(32).toString("hex")` written three times (`src/box/docker.ts`,
     `src/host/personal-boxes.ts`, `src/box/token-rotation.ts`).
   - The five-minute rotation overlap is two constants in two units (`TOKEN_OVERLAP_SECONDS` in
     `src/box/token-rotation.ts`, `TOKEN_OVERLAP_MS` in `src/boxd/token-store.ts`); the second pair
     crosses a process boundary and is defensible.
   - `tokens.jsonl` has two writers with different failure behaviour (`tokenLedger` logs,
     `appendTokenRecord` throws).
   - *Cost:* a fix to one store (a timing-safe compare, a prefix scan for leaks) has to be found and
     repeated in each.
   - *Smallest change:* one `src/web/credential.ts` holding mint, hash, prefix and compare, which the
     stores call.
   - *Trade-off:* separate stores per lifetime and holder are right (docs/106 §4.3). Separate
     primitives are not.
6. **Loopback is decided in seven places with different rules.**
   - `src/web/auth.ts` uses a set of `127.0.0.1`, `::1` and `localhost`.
   - `src/boxd/secret-field.ts` accepts any `127.x` and `.localhost`.
   - `src/web/exposure.ts` and `phone-relay.ts`, `device-sign-in.ts`, `sign-in-limits.ts` and
     `model-readiness.ts` each write their own comparison.
   - *Cost:* an exposure rule ("accepted only from this machine") is as strong as its weakest copy.
   - *Fix:* one `isLoopbackPeer` / `isLoopbackHost` pair, plus a guard rule.

7. **One resource model for two callers that need different ones: a third PVC no organisation uses.**
   - `KubeBoxes` builds every sandbox from one list, `VOLUMES` (`src/control/kube-box.ts`): `work`,
     `config` and `hostd`, 10Gi each by default (`staticDecision()` in `src/control/policy.ts`).
   - The multi-tenant control plane needs `hostd`: its tenant runs the orchestrator inside the
     sandbox (`AGENTBOX_HOST_ENABLED=1`, `src/control/kubernetes.ts`). An organisation does not: its
     orchestrator is the server pod, `provisionedBoxDriver()` (`src/box/kubernetes-box.ts`) sets no
     `AGENTBOX_HOST_ENABLED`, and `docker/box/entrypoint.sh` waits on boxd and exits before it ever
     touches `/home/hostd/.agentbox`. So in an organisation the `hostd` claim is mounted and, as far as
     the code shows, never written. Not verified on a running cluster.
   - *Cost at 100 members:* 100 extra PVCs and 100 × 10Gi = 1,000Gi of claimed storage nobody
     writes, a third of the 3,000Gi the members' sandboxes claim. Most clouds bill a provisioned
     volume by its size, used or not. Each pod also attaches three volumes instead of two, and a
     node's attach limit (a cloud setting, often a few dozen) is reached a third sooner.
     `deploy/kubernetes/quota.yaml`, if applied, caps the namespace at 60 PVCs and 200Gi of
     requests: with three 10Gi claims a sandbox, that is six sandboxes beside the 20Gi state volume,
     where its comment assumes about sixteen by memory.
   - *Smallest fix:* let the caller choose the volumes. `KubeBoxesOptions` gets the volume list,
     the control plane passes all three, and the organisation's driver passes `work` and `config`.
     Destroy must still remove a `hostd` claim left by an earlier sandbox of the same name.
   - *Enforce:* a test on `provisionedBoxDriver()`'s manifests that no claim is made for a path no
     process in that sandbox writes.
   - *Trade-off?* The one list was deliberate ("a volume added in one place and forgotten in
     another"). It should stay one list per caller, not one list for both.

## 3. Deep modules

**Strong.**
- The client API frame (`src/web/client-api/frame.ts`, `routes.ts`) hides credentials, limits,
  scopes, validation and the handler behind `mount.ts`'s two lines in the server.
- `KubeBoxes` hides seven Kubernetes object kinds behind `create`, `stop`, `restart`, `destroy` and
  `locate`.
- `PolicyGate.check` is one question with four answers.
- `BoxClient` (`src/box/client.ts`) is the only way to touch a sandbox.

**Departures.**

1. **`src/web/server.ts` (6,915 lines) is both the composition root and an implementation.**
   - It holds 133 inline `route === "METHOD /path"` routes next to 49 `*-routes.ts` modules in `src/web`.
   - The largest inline blocks are `POST /api/channels/records`, `POST /api/config`,
     `POST /api/templates/stamp`, `POST /api/templates/import`, `POST /api/automations` and
     `GET /api/state`, each 70 to 145 lines.
   - It names `process.env` on 43 lines (`git grep -c`).
   - No written rule says a new route goes in a module; the agent brief says it and AGENTS.md does
     not.
   - *Cost:* every route sees every object the server constructs, so dependencies are implicit, and
     the file sits at its ceiling.
   - *Smallest change:* move one inline block per change into a `*-routes.ts` module.
   - *Enforce:* a ratchet on the count of `route === "` in `server.ts` that only falls.
   - *Trade-off:* one composition root is right; one file that is also the routes is not.
2. **`src/host/tools.ts` (5,403), `turn.ts` (3,775, one under its ceiling) and `orchestrator.ts`
   (2,795)** are large but deep: one interface (`dispatchTool`, `runTurn`) over much behaviour. Size
   alone is not the defect there; §4 is.
3. **Shallow pass-throughs are rare.** `src/mobile-relay/index.ts` and `src/push-gateway/index.ts`
   are barrel files, harmless. No pass-through layer of consequence was found. The search was not
   exhaustive.

## 4. High cohesion, low coupling

**Strong.**
- Architecture-guard rule 17 (`src/host/architecture-guard.test.ts:312`) forbids `client-api/` from
  importing an internal route, the page or the server: a dependency direction checked by machine.
- The sandbox boundary is a protocol (`src/protocol/index.ts`, JSON over HTTP), not shared code.
- The control plane is never in the path of a turn (docs/08 §1).

**Departures.**

1. **`process.env` is read in 72 files outside the four allowed** (`arch-baseline.json` `env`). The
   list is the same 72 as when the ratchet landed (`0afea0ab`). The ratchet counts files, not reads,
   so reads inside listed files grew: 252 at `0afea0ab` (2026-10-20), 296 at `3109101f` (2026-11-12),
   310 now (`git grep "process.env" -- 'src/*.ts' ':!*.test.ts' | wc -l`).
   - *Cost:* configuration is implicit coupling: a test or a second installation in one process
     cannot vary it, which is how fixtures came to write the live home (memory: "Fixtures need a
     temp AGENTBOX_HOME").
   - *Enforce:* count reads per listed file in the baseline, so it can only fall.
2. **Role and ledger rules are repeated per route module.** `c7992c72` (INV-2313, "every Admin act
   written first") changed 38 files, 23 of them one per route module. `ADMIN_ROUTES` in the guard
   makes the repetition checked, which is good. A route wrapper that writes the ledger would make
   it structural.
3. **The engine list does not know what the image carries.**
   - The `Delegate` tool's enum is `PRESETS.map(preset => preset.name)` (`src/host/tools.ts:968`):
     always `opencode`, `claude`, `pi` and `mcode`.
   - The image installs only the pinned ones (`docker/box/Dockerfile`, recorded in
     `/etc/lumenbox/contract.json`).
   - A commercial build is `pi` only by a build argument (`scripts/image-release.mjs`,
     `LUMENBOX_RELEASE_ENGINES`: "Claude Code may not be redistributed").
   - *Cost:* a model in a commercial build is offered engines that are not there, and nothing at
     run time ties the offer to the licence.
   - *Fix:* read the image's contract when building the enum.

## 5. Locality of change

Measured on four recent concept changes (`git show --stat`):

| Change | Files | Why that many |
|---|---|---|
| `03ee4dc7` an Admin cannot take a member's sandbox (INV-2298) | 15 | inherent: a rule, its routes, tests, words in two languages, one document |
| `0cb03bfc` the change ledger (INV-2213 part 3) | 20 | inherent: contained in `src/web/client-api` and the generated `clients/` |
| `c7992c72` every Admin act written first (INV-2313 part 2) | 38 | **not inherent**: 23 are one route module each, because the rule lives in every route (§4.2) |
| `a201a13d` the word *sandbox* everywhere (INV-2311) | 95 | partly not inherent: besides i18n and documents, the word lived in 11 shelf templates and in CSS classes and copy in `src/web/*-ui.ts` outside the word tables |

Also not local:
- The volume model (§1.3).
- The approval answer (§2.1): changing what an answer records means changing two places.
- "What waits on a person" (§1.1): changing what counts means changing two or three places.

## 6. Deletion over accumulation

**Strong.** `src/deprecations.ts` holds one entry (`config/autoPersonalBox`, `removableFrom: 0.6`).
At 0.4.13 it is not past due. It is warned at start (`src/cli.ts`, `deprecationsInUse`) and held by
the surface ratchet. docs/107 was superseded properly. `engine-tools.ts` deleted its copies.

**Departures.**

1. **The classic page** (§2.2). On 2026-11-12 the rebuilt page became the default with no deletion
   date. Classic's words remain in the bundle. Three rebuilt-page strings point people back to it and
   are defined but never used (`ui.next.soon`, `ui.next.side.classic`, `ui.next.settings.openClassic`
   in `src/i18n/ui-next.ts`). `next-settings-ui.ts:5` still says "the rest of the settings are still
   the classic page's".
   - *What deletion takes:*
     1. move `LOGIN_HTML` out of `app-html.ts`;
     2. build the task record, hooks, reactions, recordings and catalog in the rebuilt page;
     3. delete `app-html.ts`, the 15 modules only it imports, `ui-app.ts`, the `?ui=classic` branch,
        nine tests' references and three layout scripts (`scripts/ui-layout.mjs`,
        `work-governance-layout.mjs`, `work-reading-layout.mjs`).
   - *Enforce:* a dated entry, like `deprecations.ts`, for an internal surface.
2. **Stale comments outlive what they describe** (the three below are corrected in this page's pull
   request). `src/boxd/main.ts` (around line 349) says "boxd
   does not authenticate this path at all", while its upgrade handler checks the token.
   `src/web/idempotency.ts`'s header says the store is "memory only", while `persistTo` exists.
   `src/channels/identity.ts:4` repeats docs/22 §8.1's retired "a door is an entrance into one box".
   Cheap to fix; not machine-checkable.
3. **Two raw appenders bypass `jsonl.ts`**: `src/web/activity.ts` and `src/host/vault.ts`. The guard
   holds them to an allowlist (rule 1), so they cannot multiply. Moving them deletes the allowlist
   entries.

## 7. Enforceable architecture

**Strong, and worth naming because few repositories have it.**

| Mechanism | What it enforces |
|---|---|
| `scripts/arch-ratchet.mjs` | no file over 1,000 lines may grow (24 held); lines over 240 characters only fall (793 held); `process.env` only in four files plus a shrinking list |
| `scripts/prompt-ratchet.mjs` | the bytes an agent is sent, per configuration, only shrink |
| `scripts/surface-ratchet.mjs` | 1,733 stable items only grow; removal only through `src/deprecations.ts` |
| `scripts/registry-guard.mjs` | chat commands, Settings panes and rule keys have one home |
| `src/host/architecture-guard.test.ts` | 18 rules: one appender, one place that asks the gate, one retry layer, one `LEDGER_KIND` per compacting ledger, `client-api` dependency direction, every Admin route's ledger (`ADMIN_ROUTES`) and others |
| `scripts/docs-lint.mjs` | headers, one current spec per domain, supersession as fields, generated index, the vocabulary of user-facing pages and the word tables |
| `scripts/test-floor.mjs` | the suite never runs fewer than 3,985 tests |

**Departures: where a ratchet counts the wrong thing.**

1. **The line ratchet is being met by joining statements.**
   - The size rule counts lines; the width rule counts lines over 240 characters and never their
     length (`scripts/arch-ratchet.mjs`).
   - `src/web/server.ts` line 214 is 43 imports on one line, 2,690 characters; line 213 is 31 imports,
     1,883 characters.
   - Since the width rule landed (`3109101f`, 2026-11-12), `server.ts` fell from 7,010 to 6,915
     lines while its characters rose from 419,229 to 458,838 (+9.4%); line 5544 is nine route calls,
     5,481 characters.
   - `turn.ts` sits one line under its 3,776-line ceiling while its characters rose 208,069 → 212,654.
   - Ten commits on 2026-11-28 alone lengthened `; import {` lines in `server.ts`.
   - AGENTS.md says "a line may not be the way under it"; the script cannot see it. **The ratchet
     is producing denser code, not smaller files.**
   - *Fix:* ratchet characters per listed file (or the total characters in over-wide lines) as well
     as lines, and let a formatter own imports.
2. **The env ratchet counts files, not reads** (§4.1).
3. **Vocabulary is not checked where a program or a phone reads it.**
   - The API's descriptions say *box*, *sandbox* and *computer* for one concept: "the person's own
     computer is on its way" (`src/web/client-api/schema.ts`). The glossary refuses *computer* for a
     sandbox.
   - The lint reads the word tables, not `schema.ts` or `docs/api/v1.openapi.json`.
   - Its URL blanking (`/[a-z]+:\/\/\S+/gi` in `proseOf`) swallows the rest of a Chinese sentence,
     so `err.phone-access-off`'s 电脑 (`src/i18n/server-errors.ts:341`) passes.
   - *Fix:* stop the URL match at CJK characters; add the schema's descriptions to the checked set.
     Field names stay `box` by the glossary's own rule.
4. **Not checked at all:**
   - "a route goes in a module" (§3.1);
   - "one needs-you computation" (§1.1);
   - "one approval answer" (§2.1);
   - "one credential primitive" (§2.5);
   - "one loopback check" (§2.6).
   Each is one guard rule of the kind the file already holds.

## 8. Trade-offs to keep, said so

- **Files as the database.** JSONL ledgers and per-agent directories (docs/03 §8, kept) cost queries
  and give a person and an agent the same view. It stands; the four SQLite files (`personal-boxes`,
  `auto-personal-box`, `transcript-index`, `control.db`) are where a transaction or an index was
  needed, and docs/05 §1 now names them.
- **`/api/v1` builds its own resources** from internal objects (docs/106 §4.1); a second row
  builder is the price of a stable contract. Only the visibility and order rules must be shared.
- **Two desktop ticket stores** (page and client), documented as deliberate in
  `src/web/client-api/desktops.ts`: a client holds no page session.
- **Separate credential stores** per holder and lifetime (docs/106 §4.3). Only the primitives
  should be shared.
- **One process for the server** with no message queue: single replica, files on one volume
  (docs/113 §3.2). Right at this scale. It is the reason the state volume is the capacity question
  (INV-2338).

## 9. Ranked actions (at most ten)

Ranked by cost removed per unit of work. None is registered; the orchestrator and Chris decide.

1. **Answer chat approvals through `answerApproval`** (INV-2342, already filed as a bug), plus the
   guard rule that only `approval-answer.ts` grants from `src/web`.
2. **Ratchet characters, not only lines**, for files over the limit and for over-wide lines, and
   un-join the import lines in `server.ts`. This stops the ratchet producing denser code.
3. **One needs-you source**: `AgentFacts.awaiting` and the Electron signal read `decisionsFor`; add
   a guard rule.
4. **Date the classic page's deletion** and move its four features and the task record; then
   delete about 9,600 lines (`app-html.ts`, its 15 private modules, `ui-app.ts`).
5. **One credential primitive** (`mint`, `hash`, `prefix`, timing-safe `compare`) used by all
   stores; one sandbox-token generator.
6. **A falling count of inline routes in `server.ts`**, and one inline block moved per change that
   touches it; write the rule in AGENTS.md.
7. **Env reads counted per file** in `arch-baseline.json`, so reads inside the 72 listed files only
   fall.
8. **Page routes for work decisions call `person-actions.ts`**, and the page's attention filter
   calls `reach.ts`.
9. **Vocabulary lint** covers the API's descriptions and stops URL blanking at CJK text; fix 电脑 in
   `err.phone-access-off` and *computer* in `schema.ts`.
10. **An organisation's sandboxes claim two volumes, not three** (§2.7): about 1,000Gi of unused
    claims at 100 members; and `quota.yaml`'s storage line brought into agreement with its memory line.

Not assessed: client UI code quality inside the rebuilt page; the Go daemons (`src/xwatchdog`);
the phone repositories; the shipped image's actual engine set (it depends on build pins).

## 10. Corrected alongside this page

The plainly stale statements found while writing docs/113 and this page, where the fix is a
correction of fact in a spec, a guide or a code comment. Decisions are not rewritten.

| Where | Was | Now |
|---|---|---|
| docs/113 §3.2, §4 | the state volume 1Gi as shipped; the export one box at a time | 20Gi as shipped with the Admin's disk notice (INV-2338, `src/host/disk-watch.ts`); the organisation-wide package and `audit verify` (INV-2314) |
| docs/05 opening | "There is no database" | no database server; names the four SQLite files |
| docs/05 §2.4 | usage "compacted to its tail past 20,000" | past 20,000, the last 5,000 or 48 hours, whichever holds more |
| docs/05 §2.4.1, `src/host/jsonl.ts` | "Twelve files" / "Eight files" compact | how many did then; 29 declare a kind now; the table names the first of each kind |
| docs/05 §7 | "No backup … nothing does it" | `agentbox backup` and `AGENTBOX_BACKUP_HOURS`, keeping seven; off unless asked for |
| docs/111 §3 | usage "48 hours plus 5,000 lines" | the same rule as docs/05 §2.4 |
| docs/106 §4.2 | desktop tickets `view` or `control` | `view`; `control` refused in v1 |
| docs/106 §5 | "Today (0.4.9) … not met" | as it stood at 0.4.9, before the parts below |
| docs/106 §8 | onboarding "Not built"; phones, relay and push "not built" | onboarding built (docs/109 §9); the server's halves of relay and push built |
| docs/109 §2, §3 | four things "at once"; "at activation (the default)" | from one act, the sandbox queued and the agent after it starts; the default depends on the backend |
| docs/22 §8.1, `src/channels/identity.ts` | a door is "an entrance into one box" | who a message reaches follows its writer (§2 Routing) |
| `src/mobile-relay/relay-server.ts`, `src/push-gateway/gateway-server.ts`, `src/push-gateway/tokens.ts` | cite docs/109 for the relay and push; the gateway "stateless" | docs/110; the gateway's registrations are in SQLite |
| `src/boxd/main.ts` (`parseVncPath`) | "boxd does not authenticate this path at all" | boxd checks only the server's box token there |

