<!-- doc: 106-stable-surface-and-client-api
     title: What stays stable: release lines, the stable list, remote access, and the client API
     family: spec
     status: current
     domain: compatibility
     updated: 2026-12-26
-->
# What stays stable: release lines, the stable list, remote access, and the client API

Until 0.4.9 everything outside our own app was internal by default, and nothing said so. That is
fine for one person on one machine. It is not fine once somebody else builds on LumenBox: runs it
for a company, shows its work board to their own customers, or opens it from a phone. This
document says what such a party may depend on, how we keep it true, and in what order it is built.

**Nothing here is built yet unless §8 says so.** Each section is the target; §8 is the state.

## 1. Three tiers, and every interface is in exactly one

| Tier | Meaning | Who may depend on it |
|---|---|---|
| **Stable** | Changes only by addition inside a release line; removal only across lines, after a deprecation | Anyone |
| **Preview** | Shipped and documented, may change in any release, listed as preview where it is discovered | Anyone who accepts that |
| **Internal** | No promise at all | Our own app and daemons only |

An interface is Stable only if §3 names it, and Preview only if it is listed where it is
discovered (`meta.preview` for the client API, the release notes for anything else). Everything
else is Internal. That sentence is the rule that stops a promise being made by accident.

## 2. Release lines

- **main** stays as it is: 0.N.z, moving fast. Its only promise is the one every release note has
  made: data from the previous release loads.
- A **stable line** is a branch `stable/0.N`, cut from a main release that passed the acceptance
  run, tagged `0.N.z`. It receives fixes only: security, data loss, crashes, and a Stable
  interface that stopped working. No features, no prompt or behaviour tuning.
- A stable line is maintained for **12 months** from its cut. When the next one is cut is decided
  case by case; the two overlap for at least three months, so there is always time to move.
- Every promise in this document is made for stable lines. The version stays 0.N: a new N is a
  new line. 1.0 is not needed to make these promises and is not implied by them.

## 3. The stable list

| # | Interface | Inside a line | Across lines | Kept true by |
|---|---|---|---|---|
| S1 | Data in the installation's home (profiles, conversations, memory, work, ledgers, vault, credentials) | Loads unchanged | Upgrades in place from the previous line, automatically, after a backup. Downgrade is refused with a message, never attempted | §6 home format + upgrade fixture |
| S2 | Box volumes (work, browser profile) | Kept across update and rollback | Same | Existing update path (docs/12) + fixture |
| S3 | `config.json` keys, and the environment variables `agentbox help` lists | Not renamed, removed or re-meant | A removed key is still read for one line and reported at start | Surface snapshot (§7) |
| S4 | CLI commands for running an installation: `box up/down/status/upgrade/rollback/rebuild/logs/attach/detach/list`, `backup`, `org-db`, `web`, `chat`, `agents`, `agent new`, `template import/share/download`, `mcp`, `usage`, `usage export`, `audit export`, `control up/status`, `events` | Names, flags, exit status. Printed text is not a contract; files written by `audit export` are, and the file `usage export` writes is ATIF 2.0, whose shape is that format's to keep (what sits under `io.lumenbox` in it is not a contract) | One line of warning before removal | Surface snapshot |
| S5 | The MCP side door (`/mcp`): its tools, terminal states, idempotency key, capability map | Additions only | Removal after one line of deprecation | `mcp-contract.ts` + snapshot |
| S6 | Webhook routines (`POST /hooks/<id>`): authentication headers, `?wait`, status codes | Unchanged | Same | Snapshot |
| S7 | Files a person writes: template format `lumenbox-template/1`, skill frontmatter, rule files | A file that loaded keeps loading and meaning the same | A new template format number; the old one still imports | Format check + snapshot |
| S8 | App and box image of the same line work together in any combination of `z` | Yes | Independent upgrades | Protocol ranges must overlap. Legacy peers connect with a missing protocol or one at least `BOXD_PROTOCOL_MIN` (docs/12 R3) |
| S9 | The Kubernetes manifests in `deploy/kubernetes/`: object names, labels, environment | Unchanged | Changes listed with the steps to apply them | Snapshot |
| **S10** | **The client API, `/api/v1`** (§4) | Additions only | `/api/v1` keeps working for at least one full line after `/api/v2` exists | OpenAPI document + contract tests |

**Internal, said out loud:** every `/api/*` route that is not under `/api/v1`; the page; the
protocol between the host and the box daemon and `/etc/lumenbox/contract.json`; prompts, tool
definitions, and what an agent or a model does; undocumented environment variables; CLI text
output. **Third-party, pinned per line and not promised:** delegated engines, model providers,
Feishu / DingTalk / Telegram.

A commercial build carries one delegated engine (pi). The others are installed by the operator
under their own licences; the image contract already allows an engine to be absent.

## 4. The client API (`/api/v1`)

One HTTP API for every client that is not our own page: a phone app, a company's own screen that
shows the work board to its customers, a script. Our page keeps the internal routes for now and
moves to `/api/v1` feature by feature; a feature a second client needs is built in `/api/v1` first.

### 4.1 Shape

- **Its own module** (`src/web/client-api/`). A handler never returns an internal object: it
  builds a documented resource from it. This is what lets the inside keep changing.
- **Pure default-deny routing, `404` outside visibility**: a pure route table lists every allowed
  method and path; anything unlisted is refused. A resource (`agent`, `work`, `conversation`,
  `deliverable`) outside what the caller may see answers `404`, not `403`, because whether another
  person's box or department project exists is itself not the caller's business.
- **One schema file is the source**: the resources and operations are declared once; the OpenAPI
  document (`docs/api/v1.openapi.json`), the request validation and the contract tests all come
  from it. A generated client is what a phone app imports, over an abstract transport so the same
  client runs directly over HTTPS or over the multiplexed encrypted relay channel (docs/110).
- **Conventions**, the same everywhere:
  - JSON, camelCase, opaque string ids, RFC 3339 UTC timestamps.
  - Lists: `?limit=` (≤100) and `?cursor=`; the answer is `{ items, nextCursor }`.
  - Errors: `{ code, error, requestId }`. `code` is from the existing stable error codes
    (INV-1686) and is what a program reads; `error` is a sentence in the reader's language.
  - Every `POST` accepts `Idempotency-Key`; a repeat within 24 hours returns the first answer. Two are reads
    with a body and answer afresh each time: `exportMessages` and `describePairingCode`.
  - `429` with `Retry-After`; `ETag` / `If-None-Match` on reads, so a phone polls cheaply.
  - A client ignores fields it does not know and treats an enum value or discriminated union kind
    it does not know as "other" (rendering the summary sentence and pointing to the web or desktop
    when an action is unknown). That rule is what makes "additions only" safe, so it is in the
    contract and enforced in code generation.
- **Versioning**: the major version is in the path. `GET /api/v1/meta` answers
  `{ api: "1.<revision>", server, installation, capabilities, preview: [...] }`; the revision goes
  up with every addition. A deprecated operation answers with `Deprecation` and `Sunset` headers
  for a full line before it goes. Preview operations are named in `meta.preview` and nowhere
  promised.

### 4.2 Resources in v1

| Area | Operations | Scope needed |
|---|---|---|
| Discovery | `GET /meta`, `GET /me` | any |
| Auth & devices | `GET /auth/providers`, `POST /auth/oauth/start`, `POST /auth/oauth/exchange` (PKCE `S256`), `POST /auth/join/check`, `POST /auth/pair/describe`, `POST /auth/pair`, `POST /auth/refresh`, `POST /auth/logout`; `GET /devices`, `DELETE /devices/{id}`; `PUT /devices/self/push`, `DELETE /devices/self/push` | any for `/auth/*`; `devices:manage` (own devices) |
| Agents | `GET /agents`, `GET /agents/{id}`; `GET /boxes` (the boxes the person holds, each with its state and how many `/inbox` items wait on them in it) | `agents:read` |
| Work (All work) | `GET /work` (filter by state, agent, top-level work, "waits on me"), `GET /work/{id}`, `GET /work/{id}/history` | `work:read` |
| Board | `GET /board` — the same work as columns and ordered cards, the projection the page shows | `work:read` |
| Decisions | `GET /inbox` (what needs this person, discriminated by kind — tool approvals, outbox drafts, secrets, questions, results set up to be accepted, paused routines, exceptions — each with `ifIgnored`; `include=information` adds what is only to read, `decision: false`, docs/121 §3), `GET /notifications/{seq}` (summary for wake-only push, docs/110 §5), `POST /work/{id}/decisions` (count as done, put off, stop), `POST /approvals/{id}` (allow `once` or `session`, deny; requires a server-verifiable biometric step-up proof bound to `(approvalId, decision)` when `stepUpRequired` is true, docs/110 §4), `POST /inbox/{id}/answer` (questions, outbox drafts, secret prompts to vault) | `work:decide` |
| Receipts | `GET /inbox/receipts?since=` (what became of what waited: each answer to an approval, a question on work or a result, and each the host ended — outcome, who and through which door, when, the person's words with `chat:read`), `GET /inbox/receipts/{id}` | `work:read` |
| Starting | `POST /conversations` (the first message to an agent, with what the share sheet handed over), `GET /templates` (the shelf, read only), `GET /skills?agentId=` (for `/`) | `chat:write`; `agents:read` |
| Routines | `GET /routines`, `PATCH /routines/{id}` (`enabled` only: the page's Pause and Turn on), `GET /routines/{id}/runs` | `work:read`; `work:decide` to switch |
| Conversations | `GET /conversations`, `GET /conversations/{id}/messages`, `POST /conversations/{id}/messages` (`clientMessageId` + `attachmentIds`), `POST /conversations/{id}/card-actions` (structured `ShowUI` actions), `POST /conversations/{id}/stop`, `POST /uploads` (scoped image, file and voice attachments), `POST /conversations/{id}/read` (the caller's own unread to 0) | `chat:read`, `chat:write` |
| Background runs | `GET /conversations/{id}/forks`, `GET /work/{id}/forks`, `GET /forks/{id}` (status, what it waits on, what it does now, handover, steps; its own conversation read-only), `POST /forks/{id}/cancel` | `chat:read`; `chat:write` to stop |
| Results | `GET /deliverables/{id}`, content by a link that expires in minutes | `files:read` |
| Files sent in a conversation | `GET /attachments/{id}` (`Message.attachments[].id`), content by a link that expires in minutes | `chat:read` |
| Live changes | `GET /conversations/{id}/stream` (ephemeral live turn deltas while a conversation is open), `GET /events` (resumable SSE for durable changes), `GET /changes?since=<durableSeq>` (ledger-backed incremental sync for a phone waking from background sleep, independent of the in-memory SSE ring) | as the resource |
| Desktop | `POST /desktops/{agentId}/tickets` → a link valid for one use within 60 s, `view` (`control` is refused in v1: §8.1, `src/web/client-api/desktops.ts`) | `desktop:view` |
| Desktop clipboard | `POST /desktops/{agentId}/clipboard` → with no text, read; with text, write and optionally paste into the active window. Requires box membership and a driver or Admin; does not enable desktop control. | `desktop:clipboard` |

For work badges use `activity` and for a row localize `displayState`. The stored `state` alone cannot tell whether an answered request is queued, running or handed back. `GET /work?agentId=…&includeCounts=true` counts all visible matches before pagination. Only `counts.running` is in progress. The activity buckets including `unknown` sum to the number of matches. Never add `waitsOnMe` to that sum, since it counts the same work from the caller's perspective. On older hosts or without a stage, leave activity unknown. These fields confer no authority to act.

Not in v1, on purpose: administration (people, quotas, settings, provider keys), skills and
routines authoring, anything about the box itself, and standing (`"always"`) approval grants from a
device credential (docs/110 §4). They stay with the page until somebody needs them from elsewhere.
Outbound webhooks ("this work changed") are the first Preview candidate, because a company's own
back end wants to be told rather than to poll.

What v1 never returns: a secret or vault value, a prompt, a raw tool input, a policy record,
another person's private conversation. A message list is what the page shows that person.

### 4.3 Who is calling: three kinds of credential

| Credential | For | How it is obtained | Lifetime |
|---|---|---|---|
| **Device credential** | A person's phone or desktop client | Pairing: a signed-in page shows a one-time code (QR), valid two minutes; or mobile OAuth + PKCE against an organisation's configured sign-in channel (docs/109, docs/110) | Access token 15 min (memory only); refresh token in non-migratable device keychain, rotates on every use (idempotent retries with the same `Idempotency-Key` and concurrent refreshes within a 30 s overlap window do not revoke the family; out-of-window reuse of a spent refresh token revokes the whole device family); revocable per device |
| **Personal token** | A person's script | Minted on the page, shown once | Chosen at minting (≤ 1 year), revocable |
| **Service token** | A company's back end, e.g. one that renders the board for its customers | Minted by an admin for a named integration | Chosen at minting, revocable; carries a **view** |

- Stored as a hash, never the token (the store the MCP tokens already use, extended with scopes,
  expiry and last use). Tokens carry a recognisable prefix so a leaked one can be found by a scan.
- **What a call may do = the person's role ∩ the token's scopes ∩ what that person may see.** A
  token never raises anything.
- A service token's **view** names what it may read: which top-level work, which agents, and
  whether conversation text is included. Default: titles, states and results, no conversation
  text. The company's customers never hold our token: their browser talks to the company's back
  end, which talks to us. Cross-origin browser calls are refused unless an origin is listed.
- The shared installation token and `?token=` in an address remain for loopback only.

## 5. Remote access: what must be true off loopback

An installation declares where it is reachable — **local** (loopback, today's default),
**private** (a tailnet or a company network), **public** (the Internet) — and refuses to start in
a configuration weaker than that level requires. A weak deployment that starts is the failure;
one that refuses and says why is the product.

| # | Requirement | local | private | public |
|---|---|---|---|---|
| R1 | HTTPS (own certificate or a declared trusted proxy); `Secure` cookies; HSTS | – | required | required |
| R2 | No shared installation token, no token in an address | allowed | refused | refused |
| R3 | Every person signs in as themselves; credentials per §4.3 | optional | required | required |
| R4 | Sign-in is rate-limited per address and per account, with back-off; failures audited | – | required | required |
| R5 | State-changing requests and socket upgrades check `Origin`; cross-origin denied by default; a content security policy on the page | required | required | required |
| R6 | A desktop stream opens only with a one-use ticket (§4.2) bound to person, agent and mode; view-only unless the role allows control; idle streams close; who watched and who drove is recorded | cookie suffices | required | required |
| R7 | Host to box: the box's certificate is verified or pinned; the box token can be rotated without re-attaching; the box daemon is never published to the Internet (docs/30 stands) | – | required | required |
| R8 | An audit record of sign-ins, tokens minted and revoked, desktop sessions, and decisions made through the API; exported by `audit export` | required | required | required |
| R9 | Security backlog items S-2, S-3, S-4 (docs/10) closed | – | S-2 | all three |
| R10 | An outside security review of the remote surface, a published contact for reports, a list of third-party components per release | – | – | required before the first public deployment is sold |

As it stood at 0.4.9, before the parts below were built: the desktop stream is reachable only through the box daemon behind the box token,
the daemon is published on loopback, and the web server picks the driving or the view-only stream
from the person's role. That is sound for **local**. For **private** and **public**, R1–R4 and
R6–R7 are not met: the server speaks plain HTTP, the cookie is not `Secure`, one shared token
opens everything, and the host does not verify the box's certificate.

**Built since (INV-2204, part 1): the level, R1 and R2** (`src/web/exposure.ts`; how to set it is
docs/06 "The exposure level"). The level is derived before it is declared: a loopback bind is
local, any other bind is private, and `AGENTBOX_EXPOSURE` overrides either — `local` on a wider
bind is an operator's statement, repeated at every start. R1: private and public do not start
without an `https://` public address (the terminator in front is the declared proxy; the server
handles no certificate), cookies are `Secure` and responses carry HSTS, and `X-Forwarded-Proto`
is believed from nobody. R2: off local the installation token is refused in an address, ignored
as a cookie, and accepted as a bearer header only from the server's own machine or, on a tenant's
box, from the control plane's gateway.

**Part 2: R4 and R5** (`src/web/sign-in-limits.ts`, `src/web/browser-guard.ts`; docs/06 "Sign-in
limits and what a browser is held to"). R4, off local: every way a credential is tried asks one
limiter, by address and by account, with back-off to a ceiling, `429` and `Retry-After`; tries
that did not get in are recorded without the credential and exported by `audit export`. The
address is the last `X-Forwarded-For` entry, the one the declared proxy appended. R5, at every
level: where a request that changes something, or a socket upgrade, names an origin (`Origin`,
else `Referer`), it must be this installation's own; a request with a bearer credential, one
that names no origin at all (a program, not a browser) and a webhook are not asked; no
cross-origin header is ever sent; the page
has a content security policy whose `script-src` still allows inline script, which is the part
of R5 not met; a door's sign-in state is bound to the browser that started it.

**Part 3: R6, and R8 for sign-ins and desktop sessions** (`src/web/desktop-streams.ts`; docs/06
"Desktop streams"). Off local the desktop's socket opens only with a ticket — one person, one
desktop, one mode, one use, sixty seconds — issued by redirecting the desktop page to itself with
the ticket where noVNC reads its socket's path; the mode is the lower of what was asked and what
the roster role allows; a stream nothing moves on for fifteen minutes is closed; a stream whose
holder's access ends is closed at once. At every level each stream's opening and closing, and
each sign-in that worked, is recorded and exported by `audit export`. Of R8, tokens minted and
revoked and decisions made through the API are not recorded yet. R7 is not built.

**Part 4: R7, and the rest of R8** (`src/box/box-tls.ts`, `src/box/token-rotation.ts`,
`src/boxd/token-store.ts`, `src/web/token-ledger.ts`; docs/06 "The host and its boxes"). The box
daemon speaks plain HTTP; what identifies the box is decided per kind:

| Box | How the host reaches it | What identifies the box |
|---|---|---|
| This machine's Docker box | HTTP to a port published on loopback | loopback: nothing else can answer there. No TLS |
| A personal box (Docker) | the same | the same |
| A tenant's or a personal box on Kubernetes | HTTP to the pod's ClusterIP; the gateway → tenant hop likewise | the NetworkPolicy that admits only the control plane's pods. No TLS |
| An attached box over a tailnet or an SSH forward (docs/30) | HTTP | WireGuard's peer keys, or SSH's host key. No TLS: docs/30 stands |
| An attached box behind a TLS terminator | HTTPS | its certificate: verified when an authority vouches for it for that name; otherwise its public key is pinned on first use (`box-pins.json`) and a different one is refused, before anything is written to the connection, with what to do (`box attach … --replace`) |

Before this, the desktop page and socket accepted any certificate while the box client accepted
only authority-vouched ones. A box's token can be rotated from Settings → Computers or
`agentbox box rotate-token <name>`: the box accepts the new token from the moment it is named and
the old one until five minutes after the host confirms the switch, across a restart of either
side; nothing is re-attached and no agent stops. Tokens minted, revoked and rotated are in
`tokens.jsonl`, approvals answered through the API or the Outbox name who answered them
(`user:<person>`) in `policy.jsonl`, and `audit export` carries both.

**Part 5: R9 and R10 for public** (INV-2217; `src/web/exposure.ts`, `src/web/gateway-identity.ts`,
`src/control/passwords.ts`; docs/06 "What public adds"). Public starts only with what private needs
plus: the proxies `X-Forwarded-For` is believed from named (`AGENTBOX_TRUSTED_PROXIES`), because
R4 counts by that address and on the Internet anyone can write it; S-3 closed — the gateway's
password list holds scrypt hashes, none in clear and none generated; S-4 closed — the gateway
signs who a request is with a key only it holds, and a box behind it believes nothing else. S-2
was closed for private and public in part 1. R10: the contact for reports is `SECURITY.md`
(private reports through GitHub's advisories); every release build writes the third-party
components the app carries, with their licence texts, to `dist/third-party-licenses.txt`, packs
it into the app, and `release-check` refuses a release whose list is missing, stale or short of
the dependency closure. The outside review is not something code can do; it is still owed before
the first public deployment is sold. Not met at public, and not part of R9–R10: R5's strict
`script-src` (the page still allows inline script).

Where else a box is started from is changed with it (INV-2299):

- **A personal box on Kubernetes**: its Secret is re-written from the host's token file once the box
  accepts the new token and the host holds it, before the switch is confirmed. A pod restarted
  before that takes the new token from its config volume; one re-created after it boots with it. A
  Secret that cannot be written is said, and the next start from this installation writes it again.
  The box's daemon keeps its rotated token across a start whose `BOXD_TOKEN` is any token it has had
  (a Secret one or more rotations behind), and obeys only one it never had.
- **A tenant's box on the control plane**: an account holder asks `POST /api/admin/box/rotate-tokens`
  on the control plane, not the tenant's box — the tokens are in the control plane's store, which the
  gateway reads on every request, and in a Secret the box cannot write. Both the box token and the
  UI token are fixed in the pod's environment, so the pod restarts with new ones (its volumes are
  kept), in this order: the Secret takes the new tokens and the old UI token with the time it ends
  (the restart's timeout plus five minutes); the pod is re-created and takes both; the store takes
  the new ones; the Secret drops the old one. The gateway's token is accepted at every step, and
  after the time only the new one is. Asked and done are both rows in the control plane's audit
  table; neither carries a token. The compose and static allocators say they cannot.

## 6. Upgrades that can be promised

- **One home format number.** `home/FORMAT` holds an integer. Changes to stored data are numbered
  migrations run in order at start, after a backup, each recorded. Today's one-off migrations
  become migration 1…n. A binary that meets a higher number than it knows stops with a message
  naming the version to install: the downgrade fence docs/05 has for one file, for all of them.
- **An upgrade fixture per line.** A home and volumes written by the last release of the previous
  stable line are kept as a test asset; the suite upgrades them and reads everything back. The
  acceptance run gains "install the previous line, use it, upgrade, check".
- **Clients.** A `/api/v1` client keeps working for the life of v1. `meta` lets a client see what
  the server can do instead of guessing from a version.
- **Config.** A deprecated key is read and reported for one full line.

## 7. How it stays maintainable

- **One surface snapshot** (`surface-baseline.json`, checked by `npm run arch`, the same shape as
  the prompt ratchet): CLI commands and flags, config keys, documented variables, MCP tool
  schemas, webhook headers, frontmatter keys, and the OpenAPI document. An addition updates the
  snapshot and needs a line in the release notes. A removal or a changed type fails unless the
  item is in the deprecation list and its line has passed.
- **One deprecation list** in code: what, since which line, what replaces it. The start-up
  report, the `Deprecation` header and the release notes read from it.
- **Contract tests** run the OpenAPI document against a real server: every operation, every
  documented error, and each scope refused without its scope.
- **The architecture guard** refuses an import of an internal route's body type into
  `client-api/`, and a second definition of a resource.
- **Fixes flow one way**: merged to main first, then picked to the stable branch; a stable branch
  has its own `npm test`, release check and acceptance run before a tag.

## 8. Order, and where each part stands

The first party to build on this is an organisation: the server on their Kubernetes, members
signing in with DingTalk, one box per member, our own page and desktop app as the clients
(docs/109). That fixes the order: remote access at the **private** level is needed before the
first delivery; the client API is needed only when they show the board on a screen of their own.

| Step | Contents | State |
|---|---|---|
| 1. Stable line | §2 branch and release process; §6 home format, migrations, upgrade fixture; §7 snapshot and deprecation list; single-engine image gate | Not built. `BOXD_PROTOCOL`, the template format check and the update/rollback path exist |
| 2. Organisation onboarding | docs/109: DingTalk sign-in, activation that makes the person, their box and their agent, the first chat, organisation skills | Built; docs/109 §9 says step by step what stands |
| 3. Remote access, private level | §5 R1–R8 at **private**, and R9's part for that level (S-2 of docs/10 closed); a cluster rerun of what 0.4.8 fixed (sessions across a restart, Admins managing every member's box) | Part built (INV-2204 parts 1–3): the declared level and its start-up check, R1, R2, R4, R5 (except a strict `script-src`), R6, R7, R8, and S-2 closed for private. Not done: the kind pass through a TLS Ingress. Role-chosen view-only stream, per-person hashed MCP tokens and the audit export exist |
| 4. Client API, read slice | `/meta`, `/me`, `/agents`, `/work`, `/board`, `/events`, `/changes`; pure default-deny route table; service and personal tokens with scopes and views; OpenAPI + contract tests | Built (INV-2213, three parts): `/meta`, `/me`, `/agents`, `/work` (with history), `/board`, `/changes`, `/events`, the route table, personal and service tokens, the OpenAPI document on the surface ratchet, the contract tests and the Swift and Kotlin generation check — §8.1. The page has no form for the tokens yet (INV-2316); minting asks for a sign-in in the last ten minutes (INV-2318, §8.1) |
| 5. Client API, the rest; remote access, public level | Auth & device credentials, polymorphic decisions, conversations & uploads, deliverables, desktop tickets; R9–R10 | Built (INV-2214 parts 1–4): auth and device credentials; decisions, the inbox and step-up; conversations, uploads and the live stream; deliverables and desktop view tickets, §8.1. R9–R10 (INV-2217, §5 part 5): built, except the outside review R10 asks of a person |
| 6. Shared storage for an organisation; mobile apps | Shared storage: a design of its own. Native iOS and Android clients, encrypted relay and wake-only push: docs/110 | Decided in docs/110. Shared storage not built; the server's halves of the phone relay and push are built (`src/web/phone-relay.ts`, `src/web/client-api/push.ts`, docs/110 §3.2.1, §5.1); the apps are in their own repositories |

### 8.1 The client API as built (INV-2213)

**Where it is.** `src/web/client-api/`: `schema.ts` declares every operation, resource, scope and
error once; `openapi.ts` builds `docs/api/v1.openapi.json` from it; `routes.ts` is the pure route
table and the parameter check; `frame.ts` runs every request in one order — route, credential, limits,
scope, parameters, handler — and answers in one shape; `handlers.ts` builds each resource field by
field; `mount.ts` wires it to the server, which mounts it in two lines before the page's gate. A
`POST`'s first answer is kept 24 hours for its `Idempotency-Key`, per credential and operation, in
`<home>/client-api-idempotency.jsonl` (no `POST` exists in the read slice; the frame's test proves it). The
architecture guard refuses an import of an internal route, a page or the server into `client-api/`,
and a resource declared outside `schema.ts`.

**What was decided here that §4 left open:**

- **Open enumerations are strings.** A field with a fixed set of values is `type: string` with the
  known values in `x-extensible-enum`, never `enum`: a generated decoder then keeps an unknown value
  as itself instead of failing, and the app's own `.other(raw)` takes it. The known values are still
  on the surface ratchet, so removing one is a break.
- **No nulls.** A field with no value is absent; `nextCursor` is absent on the last page.
- **Times to the second**: `2026-11-28T10:00:00Z`. The Swift generator's default decoder refuses a
  fraction (measured: `.000Z` fails `getMe` in `clients/codegen/swift`).
- **`/meta` needs no credential**: a phone reads it before it signs in (docs/110 §4). It names the
  server's version; that is the price of a client seeing what the server can do. Since 1.19 it also
  names the installation (`installation.id`, `installation.name`, INV-2751, §8 "Which installation").
- **v1 takes v1 credentials only.** The page's cookie and the installation token are refused on
  `/api/v1` (`api-credential-invalid`), at every level; the page keeps its internal routes until a
  feature moves (§4).
- **A service token reads for the Admin who minted it**, while they are one: demoted or removed, it
  answers `access-removed`. Its scopes are read scopes (`agents:read`, `work:read`, `chat:read`,
  `files:read`). Its view names nothing until the Admin names it: agents (`allAgents` or
  `agentIds`), work (`allWork` or `workIds`), and `conversationText`, false by default.
- **A personal token** may be minted by any person, viewers included — the role still bounds it —
  for at most 365 days (90 unless chosen); a service token likewise.
- **Unknown query parameters are refused** (`api-param-unknown`), so a typo or a filter this server
  does not have is said, not silently ignored. A newer client reads `meta.capabilities` first.
- **Limits**: 600 requests a minute per credential, 120 per address for what needs none, answered
  with `api-rate-limited` and `Retry-After`. `POST /auth/join/check`, which waiting phones repeat, has
  120 per address of its own, so an office full of them takes nothing from a colleague's sign-in. A token that does not work is a sign-in try (R4, door
  `client-api`), limited and recorded in `sign-ins.jsonl` like the side door's.
- **The revision rises with every addition**, and `npm run arch` holds it to that: an `api/…` item
  added without raising `API_REVISION` fails, and the revision never falls.

**Tokens.** Minted, listed and revoked through the page's internal routes
`GET /api/client-tokens`, `POST /api/client-tokens` (`kind`, `label`, `scopes`, `expiresInDays`,
and for a service token `view`), `POST /api/client-tokens/revoke` (`id`); the operator may name the
person with `principalId`. Kept in the side door's hashed store (`mcp-tokens.json`): id, kind,
scopes, expiry, last use to the minute, view; `lbxp_` and `lbxs_` prefixes. Minting and revoking —
by the holder, an Admin or a directory sync — are in `tokens.jsonl` with who. The page has no form
for them yet.

**Agents, work and the board (part 2).** `GET /agents`, `/agents/{id}` (`agents:read`); `GET /work`,
`/work/{id}`, `/work/{id}/history`, `/board` (`work:read`). What a person may read is one function
for the page and the API, `src/web/reach.ts`: an agent by its box's members, work by its agent or,
when nobody holds it, by whether they asked for it — and the box is the boundary for Admins too.
Outside it the answer is `api-not-found`, the same as for nothing at all.

- **Work's `state` is the board's own word** (`open`, `doing`, `blocked`, `review`, `done`,
  `dropped`), not a translation; the schema's description maps each to the words a client may
  show (`open` is "ready", `doing` "in progress", `review` "in review"). There is no "needs you"
  state: `waitsOnMe` (with `waitKind`) is the page's own mark — the attention it computes for the
  person (`attentionFor`) — and any live state may carry it.
- **Where work stands** (INV-2709, 1.16): `stage` is the page's own (`taskStage`, docs/99 §4; nine
  values) with `needsPerson`; `waitReason` and `waitEndsWhen` are why its work waits and what ends
  that — the page's reason (`workWait`, eleven values) and one ending each from a closed list; `settled`
  (with `settledAt`) is how the newest wait on a person ended, the page's answered line (`receiptOf`):
  `closed` and `lapsed` are the end of asking, never `accepted`. All are read from the world the page's
  task view reads (`stageWorldOf`); where it cannot be read, `stage` and the wait are absent, not guessed.
  `state`, `waitsOnMe` and `waitKind` mean what they meant.
- **Top-level work** is a task nothing made (no `origin.parentId`); `topLevelId` is the highest one
  the caller may read, and `?topLevelId=` lists it with what was made for it.
- **Order**: `/work` most recently changed first (a keyset cursor, exact across pages; work that
  changes moves to the front, which `/changes` reports); `/agents` by name; history oldest first.
  A cursor names its filters and is refused (`api-cursor-invalid`) under others.
- **The board** is a column per state in the page's order — what waits on the person first, then
  the board's own order (`boardOrder`) — with `total` and the first `limit` cards; the rest through
  `/work?state=`. Titles are in the request's language. A question answered in a chat is neither
  listed nor on the board, as on the page; it is still readable by id.
- **A service token's view**: agents it names (or all its Admin may reach); work under the
  top-level work it names, with what was made for it, or with `allWork` the work its agents hold.
  Without `conversationText`, no work description and no history notes; titles, states and the
  result line (`summary`) remain.
- An agent hidden from listings is not in `/agents` and still answers by id. `hasDesktop` (INV-2214
  part 4) says whether its sandbox has a desktop to watch now; like `status`, not a durable change.

**Durable sync (part 3).** `GET /changes?since=` and `GET /events` (SSE) both read one ledger on
disk, `changes.jsonl` (docs/05 §2.4.1), not the page's 512-frame ring:

- **A change record** is `{ seq, at, type, id, op }` — `work` or `agent`, `upsert` or `delete` — and
  nothing of what the thing says; the client fetches it through the same sight as every read. A
  record is listed only when the caller may read the thing now, or, gone, could have read it by
  what the ledger kept (who asked, who held it, which box); a service token is not told of gone work
  unless its view takes all work. Each type needs its read scope: `work:read`, `agents:read`.
- **Each thing once**: a page of `/changes` (≤ 1000, 500 by default) holds the newest change of each
  thing it covers; `durableSeq` is where to go on from, `hasMore` says to ask again at once.
- **Retention and reset**: 30 days and at most 200,000 lines, the newest always. A `since` older
  than what is kept, or beyond the newest (another installation's history), answers `reset: true`
  with the current `durableSeq`: drop the cache, reload, go on from there. `/events` says the same
  with a first `reset` event.
- **`/events`**: `Last-Event-ID` is a `seq`; the stream replays from the ledger what changed since,
  once each, then sends `ready` with the newest position, then live `change` events. No
  `Last-Event-ID`: it starts now. It ends when the credential stops being valid, and when the
  server stops. The page's own `/api/events` and its ring are unchanged.
- An agent's `status` (working, idle) is not a durable change; agents are written when they come,
  go or change what a client shows of them.

**Generation.** `clients/codegen/` holds a Swift package (swift-openapi-generator) and a Kotlin
project (openapi-generator, `kotlinx.serialization`, as lumenbox-android uses) that generate from
the document and decode every example of the contract package (`clients/contract`, docs/110 §6.1):
the real answers, refusals and live events, and each as a newer server sends it. CI's
`client-codegen` workflow runs both when the document, the schema, the package or the check
changes; the package's own check holds its examples to the document (INV-2217 replaced the
hand-written `clients/codegen/fixtures` with it).

**Device credentials (INV-2214, part 1).** `src/web/device-credentials.ts` (the store, `devices.json`),
`src/web/device-sign-in.ts` (starts, codes and pairing codes, in memory), `client-api/auth.ts` (the
operations), `src/web/device-routes.ts` and Settings → Mine → Phones (the page's half). Operations:
`GET /auth/providers`, `POST /auth/oauth/start`, `POST /auth/oauth/exchange`, `POST /auth/join/check`,
`POST /auth/pair/describe`, `POST /auth/pair`, `POST /auth/refresh` (no credential; the last five take one in the body), `POST /auth/logout` (a
device credential), `GET /devices` and `DELETE /devices/{id}` (`devices:manage`). What was decided here
that §4 and docs/110 left open:

- **This server is the authorization server the app talks to.** The app sends its PKCE challenge and
  its own `redirectUri`; it opens `/auth/<door>?device=<id>` on this server — the page's own door
  (door-sign-in.ts), with the same state, browser binding and admission rule — and the vendor sends the
  person back to this server, which holds the vendor's secret. The app is then sent a code of ours:
  one use, one minute, only with the verifier and the exact `redirectUri` the sign-in started with
  (RFC 6749 §4.1.3). The vendor's own code never reaches the phone.
- **Only an app's own address is sent a code**: a `lumenbox:` address, `http://127.0.0.1:<port>`
  / `[::1]` for a desktop client (RFC 8252), or an https app link registered in `AGENTBOX_APP_REDIRECTS`
  (INV-2332), matched exactly after URL parsing. Any other web address would let somebody start a
  sign-in, send its link to a colleague, and collect the colleague's code — PKCE does not stop the one
  who made the challenge. A custom scheme can be claimed by another app on the same phone; docs/110
  §4.4 asks the apps to move to verified https app links before general availability, and says how an
  operator registers the official or a white-label app's link. Nothing is registered by default.
- **Not let in is an answer, not an error**: `200 { status: "asked_to_join", message }` (docs/110's
  word), with no credential; their request is with the Admins as on the page. Outside the
  organisation, not linked, or the vendor failing: the browser goes back to the app with
  `error=access_denied` and `error_description` (`not-a-member`, `not-linked`, `vendor-refused`).
- **Waiting for an Admin** (1.37, `src/web/join-waits.ts`): `asked_to_join` also carries
  `wait: { token, checkAgainInSeconds }`. `POST /auth/join/check` with the token answers `asked_to_join`
  again while the request is with the Admins, and the finished sign-in, tokens and all, once the person
  was let in: the phone goes in by itself. Every judgement is the server's, from the roster at that
  moment; the app only asks again, every 15 seconds while its page is open and when it is opened
  again. The token proves the sign-in just made (`<door>:<subject>`) and admits nobody: a check from
  somebody not let in gets nothing. It works once, for seven days; it is over sooner when the request
  is dismissed, the door is given another app or organisation, or the person's access ends. A dismissed
  request answers `join-declined` (1.38): the app says that the request was declined, without the Admin's
  reason, and signing in asks again. All the others answer `join-wait-over`, and the person signs in
  again. An app that does not know `join-declined` takes it for a wait that is over, as before. Kept as
  a hash in `join-waits.json`, so a restart ends no wait. An older server sends no `wait`, nor does the public pilot: there the person
  signs in again, as before. Nothing wakes the phone when the app is closed; the channel's bot writes to
  the person when the request is approved or declined (docs/109 §3), and when their assistant is ready.
  A browser waits too, on `/join-request` (`src/web/join-wait-page.ts`), with a wait of its own that
  signs nobody in and that `POST /auth/join/check` does not know.
- **Pairing**: *Connect a phone*, the icon beside the account, shows a QR code holding
  `lumenbox://pair#server=<public origin>&code=<code>` (the fragment, so nothing on the way logs it):
  two minutes, once, signing the phone in as the person who showed it. Showing one needs a recent
  sign-in (below) and the public address; it is recorded (`pairing-shown`).
- **What a scanned code is** (1.36, `client-api/pairing-code.ts`): `POST /auth/pair/describe` takes the
  code and spends nothing. `ready` comes with the installation as `/meta` names it, the account's name
  and the seconds left. `expired` (its two minutes, or the sign-in it was shown from, are over), `used`
  and `unknown` come alone: a code that no longer works names nobody and no organisation. The checks are the server's, so a phone's
  confirmation page only shows the answer. Why a code stopped is kept as a hash, in memory, for an hour
  (`mobile-relay/ended-codes.ts`); after that, or a restart, it is `unknown`. Only an `unknown` code is a
  sign-in try. `POST /auth/pair` still answers `pairing-code-invalid` for all three, so an app built
  before this reads what it always did; a newer one asks again for which it was. An older server has no
  `describePairingCode` in `/meta`'s `capabilities`: the app pairs as before. A personal installation
  gives the same answer inside the pairing channel (docs/110 §3.2.1).
- **Tokens**: an access token `lbxd_` + 64 hex, fifteen minutes; a refresh token `lbxr_` + 64 hex,
  thirty days from its issue, and never past a year from the device's sign-in. **One family per
  device sign-in**: a family revoked is the device ended. Stored as SHA-256 only (`devices.json`,
  docs/05). A device's scopes are fixed, not chosen by the app: everything but `desktop:control`
  (docs/110 §4: desktop streams are view-only; clipboard access is separate).
- **The 30-second window** (docs/110 §4) is not a second live token: a spent refresh token presented
  within 30 seconds answers `409 refresh-superseded` and ends nothing — the device's other process
  holds the new pair — and a retry with the first request's `Idempotency-Key` within those 30 seconds
  answers the same pair. Past 30 seconds the device ends, for whoever holds its tokens, with
  `access-removed`, and `tokens.jsonl` says `refresh-reuse`.
- **An answer that holds a token** (`x-secret-answer`: exchange, pair, refresh) is sent with
  `Cache-Control: no-store`, and its `Idempotency-Key` replay lives in memory for 30 seconds, never in
  `client-api-idempotency.jsonl`: a day-long replay of a refresh would let whoever has the spent token
  and the key take the live pair without the reuse being seen.
- **A device ends** when it is deleted (`DELETE /devices/{id}`, or Phones on the page — an Admin may
  remove anyone's), signs itself out (`/auth/logout`), its refresh token is reused, its person leaves
  in a directory sync (only the devices of that sign-in when they keep another), is removed by an
  Admin, or is signed out everywhere; and a device whose sign-in an Admin took from the person is
  refused as ended. Every ended device's calls answer `401 access-removed` — not counted as a sign-in
  try — until its last token's time is over; its open `/events` streams close at once (not at the
  next ping) and open desktops are rechecked.
- **Tries count**: a code, pairing code or refresh token that does not work is a sign-in try (R4, door
  `client-api`, reasons `auth-code`, `pairing-code`, `unknown-refresh-token`); a waiting address is
  refused before its body is looked at.
- **A request body** is checked against its schema: a field it does not take is refused
  (`api-param-unknown`), `null` is the same as absent (a generated client may send it), and a known
  value of an open enumeration is not enforced on input — an older server takes a newer app's
  platform. A `DELETE` answers what it did, with no `ETag`.
- **The step-up key is registered at sign-in** (`stepUpKeyId` + `stepUpPublicKey`, a P-256
  SubjectPublicKeyInfo, both or neither), so a device enrolled now can make the proofs part 2 checks.
- A person's first sign-in on a device asks for their own computer, as the page's first visit does
  (INV-2203). `PUT`/`DELETE /devices/self/push` are INV-2215's.

**A recent sign-in to mint (INV-2318).** The session cookie now signs `identity|epoch|signedAt`.
Minting a personal, service or side-door token, showing a pairing code, making an invite (redeemed, an
invite is a fresh sign-in, so a stale session could otherwise launder itself through one — for itself or
a new Admin) and making a box's connection code need a sign-in in the last ten minutes (`src/web/recent-sign-in.ts`); otherwise `403 sign-in-again`, and the page offers to sign
in again. A cookie from before the field still reads the page and mints nothing — kept valid rather
than signing every organisation out at an upgrade, since only minting depends on the time. Not asked:
the local level, the installation's own credential (the operator), and a person a gateway vouches for
on each request. Each mint's record names the sign-in it relied on (`signedInAt`); invites and connection
codes are recorded in `tokens.jsonl` too (`kind: invite`, `connect-code`), never the code. Taking one
sign-in from a person ends the devices made from it and closes their open streams at once.

**Decisions (INV-2214, part 2).** `client-api/inbox.ts` (the operations), `client-api/step-up.ts`
(the proof); the page and the API now share one home for each: `web/decisions.ts` (what waits on a
person — the page's own `attentionFor` over approvals, Outbox drafts, questions, the board's proposals
and requests, paused chains and routines, failures handed over), `web/approval-answer.ts`,
`web/outbox-answer.ts`, `web/secret-requests.ts`, `web/person-actions.ts`. Operations: `GET /inbox`,
`POST /approvals/{id}`, `POST /inbox/{id}/answer`, `POST /work/{id}/decisions`, `GET /notifications/{seq}`,
all `work:decide`. What was decided here:

- **One item, discriminated by `kind`**, with the payload of its kind in a field of that name
  (`approval`, `draft`, `question`, `secret`, `closeProposal`) rather than `oneOf`: every generator
  decodes it, and an unknown kind is shown by `title` and `detail` and opened on the page. `actions`
  says what may be done here; a viewer's items carry none they cannot take.
- **What is answered here**: approvals (allow `once`/`session`, deny), Outbox drafts (approve, edit,
  reject), questions (the person's words, which settle the question and reach the agent as their
  message), secrets (save to the vault, dismiss; Admins), and work (done, keep open against a close
  proposal, put off, stop — stop cancels what runs, and is refused rather than dropping work that runs and
  cannot be cancelled from here). A paused chain is answered here too since part 3: by a message, to
  whichever of its two agents the person reaches. Listed and answered on the page: a held routine,
  a failure handed to a person, an undelivered message, a verification, organisation knowledge.
- **The step-up rule** is the gate's own tiers (`host/side-effects.ts`): allowing an approval of
  `reach`, `spend`, `credential`, `irreversible` or `run-later` needs a proof, and so does one whose tier
  is unknown (an extension's confirmation, an approval from before the tier was kept: `policy.jsonl`'s
  `approval-requested` now carries `tier`). Approving or editing an Outbox draft always does — it goes
  outside. Saving a secret does too, and its proof covers the value: a stolen fifteen-minute token must
  not plant a key or an endpoint of its own choosing for an agent to use. Denying, rejecting, dismissing
  and answering a question never do — a question's answer is the person's message to the agent, and
  messages (conversations, part 3) are not stepped up either.
- **The proof**: ECDSA P-256 / SHA-256 by the key the device registered at sign-in, over
  `lumenbox-step-up/1\n<deviceId>\n<item id>\n<decision>\n<detail>` — for an approval the decision
  `allow:once` or `allow:session` and the detail `-`, the item id the approval's; for a draft `approve`
  with `-`, or `edit` with BASE64URL(SHA-256(UTF-8 words)) without padding; for a secret `save` with the
  same digest of the value; the item id the inbox item's —
  DER or raw `r||s`. Only a device has one: a personal
  token cannot allow an outside action. Platform attestation (App Attest, Key Attestation) is not checked
  in v1: the server proves possession of the registered key, and the apps create it to need biometrics
  for every use (docs/110 §4).
- **`always` is refused for every v1 credential**, not only devices: a standing grant is the page's. The one exception is a chat answered by a linked member: a sender who resolves to a roster person may grant `always` from Feishu or DingTalk, recorded as `user:<person> channel:<type>`, while a chat account with no roster person answers `once` or `session` only (Chris, 2026-11-29; docs/manual/approvals.md).
- **Who answered**: `user:<person> device:<id>` (or `token:<id>`) in `policy.jsonl`, and the person's
  name on the draft.
- **A secret's value** goes to the vault and nowhere else: `POST /inbox/{id}/answer` is a `secret`
  operation, so its `Idempotency-Key` replay is memory-only and the replay file keeps no digest of it.
- **The inbox in the change record**: type `inbox`, routed by the item's agent or the person who asked
  (never its words); `GET /notifications/{seq}` answers the words for an `upsert` only while the item
  still waits on the caller. The push itself: **Push (INV-2326)** below.
- A question its person answered no longer waits, on the page or here, before the sweep settles it; it is
  settled once the answer is in the agent's queue, so an answer refused on the way leaves it waiting.
  Only the person a question waits on settles it (INV-2340): their answer here, or their own words in the
  conversation — a person's message in the transcript records who spoke (`by`, the principal it ran for).
  Somebody else in the sandbox speaking there does not, and the question still expires to its default. A
  question put to nobody in particular is settled by anyone speaking, as before.
- **A question put to a person waits on that person alone** (INV-2329): the identity a chat door reached
  (`asker`) or the person whose turn asked (`forPerson`, the turn's principal, recorded by the question
  watch). Everyone else who may enter the sandbox still reads the exchange in the conversation, but it is
  not in their `/inbox` or their "waiting on you", `GET /notifications/{seq}` does not answer them about it,
  and their phones are not woken. A turn nobody signed in to — the desktop app before sign-in, the CLI, a
  routine: the installation's own credential — is the installation's one Admin's, by the rule `GET /api/me`
  uses (`soleAdmin`, INV-2343), so its question waits on that Admin alone. With several Admins, or none, it
  is nobody's in particular and waits on everyone who reaches its agent. One rule, in
  `attentionFor` under `web/decisions.ts`, for the page, `/inbox`, the words and the wake.
- **An agent's row and the desktop's "needs you" read the same list** (INV-2350): `facts.awaiting` in
  `GET /api/state` is the first, by urgency, of the person's own decisions with that agent (`agentWaits` in
  `web/agent-facts.ts`, over `decisionsFor`, read once per request), so an Outbox draft, a close proposal or a
  held routine that wakes the phone also marks the row and notifies the desktop, and a question put to somebody
  else does not. An agent that waits on somebody else in the sandbox says whom (`facts.waitingOn`: a name and a
  kind) and raises nothing; nobody signed in, the operator is waited on for everything. Every item is built in
  `host/attention.ts` (`attentionFor`, or `listedItem` for those the page adds), which `architecture-guard.test.ts`
  holds. The chat doors are told by another path, on purpose: `notifyApproval` in `channels/manager.ts` sends an
  approval, when it is raised, to the chat that last spoke to the agent or else to its owner's — one delivery to
  where the person already is, with its own buttons, not a list. It decides nothing about who is waited on: the
  approval is in the inbox of everyone who reaches the agent whether or not a chat was told, and an answer in any
  one place settles the one consent record (`policy.ts`), so it leaves every list at once.
- A paused chain is shown to whoever reaches either of its agents (the page too); a secret is saved only
  for the agent the person was shown; an `Idempotency-Key` reused for another target is a conflict; a
  cursor whose item was answered meanwhile answers `api-cursor-invalid` rather than restarting the list.

**Conversations (INV-2214, part 3).** `client-api/conversations.ts` (ids, what a message is, the reads),
`client-api/chat.ts` (sending, card presses, Stop, uploads, the live stream), `client-api/chat-access.ts`
(the server's side: the live events and the change records); the page and the API share one send path,
`web/send-message.ts` (`POST /api/prompt` is it now). Operations: `GET /conversations`,
`GET /conversations/{id}/messages`, `GET /conversations/{id}/stream` (`chat:read`);
`POST /conversations/{id}/messages`, `POST /conversations/{id}/card-actions`, `POST /conversations/{id}/stop`,
`POST /uploads` (`chat:write`). What was decided here:

- **A conversation is an agent's thread** as the page's switcher lists it — `main`, an outside chat's
  (`chat`), another — with an opaque id naming the agent and the thread. A person reads those of every agent
  in a box they may enter (reach.ts), as the page does; an agent hidden from listings is left out of the list
  and still answers by id. A fork's thread is never listed — the page shows it under its parent — and,
  since 1.17, is read by id like its parent and written in by nobody (`fork-read-only`; see Background runs).
- **A message is what the page draws** of the record (`web/transcript.ts`, the page's own reading), in the
  conversation's current context, built field by field: a person's words (`sentIds`: the ids the sends
  answered), the agent's (with `aside` for words beside its steps, and the names of files it sent), a
  teammate's, a turn nobody typed as a `notice` **by its label only**, how a turn ended, a card the agent drew
  (A2UI in a string), a question it asked, and its steps **as phrases** (activity-phrase.ts: the program,
  never the command). Never a prompt, a tool's input or a host note's words. A turn nobody asked for in this
  conversation (an audit) is left out, as the page folds it away. The newest page first, `nextCursor` back to
  older ones; `after=<message id>` for what came since, which is how a client follows a `message` change.
- **A service token reads no conversation** unless its view has `conversationText` (the list is empty, a
  conversation is `api-not-found`, and no change record of one is told), and never writes: it has no
  `chat:write`.
- **`Work.conversationId` is this id** (INV-2328), the one `/conversations/{id}/…` takes: the work's
  agent and the thread it was asked in. It is given only when the caller could open it — `chat:read`, the
  agent within reach, a service token's view with `conversationText`, and the thread still there — and is
  absent otherwise. Until then the field held the thread's internal name (`main`), which no v1 operation
  accepts; this is a correction of a value no client could use, not a change of meaning, so v1 keeps the
  field and its name. No client had relied on it: the mobile apps were not released.
- **A message goes through the page's own path**: the same refusals (a context command, a model not set up,
  a card's ended work), the same turn, and in a conversation of an outside chat the same echo there marked as
  from the console, with the agent's reply after it. Writing takes a driver and reach; a viewer instructs nobody.
- **One message per `clientMessageId`**: for one person and conversation, the first answer is the answer for
  24 hours, kept where `Idempotency-Key` answers are kept (`client-api-idempotency.jsonl`; a refusal too), with
  or without that header; the same id with other words is `api-idempotency-conflict`. The record's id for the
  message (`v1-…`) is made from the person, the conversation and that id, so even past the day the board's
  admission sees the same message and keeps one. Measured on a real server (`conversations.test.ts`): three
  concurrent sends of one `clientMessageId` under three keys made one turn of a scripted model; repeats with
  the same key, another key, none, and after a restart answered the first answer and made one board request.
- **No step-up for a message or a card press** — the decision part 2 recorded is kept. A message is words to
  the agent; anything it then does outside its box is asked for on its own and is stepped up there (`/inbox`).
  A press continues work the person already asked for, and is refused when that work has ended or changed.
- **A card press** is the page's own line (`[Action "<name>" on card <id>: <context>]`, show-ui-catalog.ts)
  with the page's `surfaceAction`, so it reaches the agent exactly as a click does. Its context is a JSON
  object in a string (`contextJson`): a free-form object does not survive every code generator.
- **Stop** is the page's: the policy stops the agent's turn, recorded with `user:<person> device:<id>`. It
  acts only when a turn runs in this conversation (`stopped: false` otherwise), and it stops the agent's turn
  wherever it runs, as the page's does.
- **The live stream** (`/conversations/{id}/stream`) is transient: the agent's words as they come, a step
  starting and ending (by phrase), a turn starting and ending, a message taken, a message kept — nothing
  replayed, `Last-Event-ID` not read; what is kept is read from `/messages`. It ends when the credential stops
  being valid (at once for a device ended, as `/events`), and when the person can no longer reach the agent
  (asked when a turn starts and at each ping).
- **Files go where a chat's files go**: `POST /uploads?conversationId=&name=` puts the bytes in the
  conversation's `inbox` in the agent's sandbox through the chat door's own code (`web/chat-files.ts`: never
  into a box the sender may not enter, a second file of one name renamed), and a message names it by its id;
  the agent is told where it is in the chat door's words (`channels/drop-files.ts`). Images (`png`, `jpeg`,
  `gif`, `webp`, `heic`/`heif`, checked by their first bytes; never SVG) up to 10 MB; voice (`audio/*`) and other
  files (`application/*`, `text/*`) up to 20 MB, under the sandbox's 32 MB request. An upload's id lives 24 hours
  in memory and is its person's and its conversation's alone; after a restart the file is still in the
  sandbox and is uploaded again to be sent.
- **Change records** `conversation` (one is new, or something was sent or written in it) and `message` (a new
  one, with `conversationId`), routed by the agent, never the words, each needing `chat:read`. A conversation
  the ledger has never named is named once, with no backlog of its old messages: a client reads it whole.
- **Which device sent a message** (part 4): the board and the transcript keep the person, as from the page;
  the record of what was sent, `messages.jsonl` (channel `client-api`, the record every door writes), keeps
  the message as sent with `via: device:<id>` (or `token:<id>`) and its `clientMessageId`, and `audit export`
  carries it.

**Background runs (INV-2710, 1.17).** `client-api/forks.ts` and `client-api/schema-forks.ts`, reading
`web/fork-read.ts` (`forkAccess`). Operations: `GET /conversations/{id}/forks`, `GET /work/{id}/forks`,
`GET /forks/{id}` (`chat:read`); `POST /forks/{id}/cancel` (`chat:write`). What was decided here:

- **No second fork model.** A `Fork` is the page's own projection of the fork history (`serializeForkSummary`:
  what `GET /api/transcript?sync=1` and `fork_update` carry, with the live step and the usage), built field by
  field; a list is the page's — a conversation's newest 24, a work's as its panel lists them — with how many
  are `done` and how many still go (`running`, `waiting`). Its status is the page's seven (`fenced` included).
- **What it did is its own conversation**: `conversationId` is read with `/messages` and `/stream` as any other,
  never listed, and refuses every write (`sendMessage`, `sendNow`, `sendCardAction`, `stopTurn`, `uploadFile`)
  with `409 fork-read-only`, as the page refuses one: only the turn that sent it out steers it. `GET /forks/{id}`
  adds the handover (the person's words forwarded, scope, what not to touch, when done) and the chain of steps.
- **Who may read a run** is who may read the conversation that sent it out: its agent within reach and, for a
  service token, a view with conversation text; otherwise `api-not-found`, and no change record of it is told.
- **An approval a run bubbled up** stays on the parent's "Needs you" (INV-2603); the run names it
  (`waitingApprovalId`) and the inbox item names the run (`InboxItem.forkId`).
- **Stop is the page's stop** (`cancelForkById` through `POST /api/forks/cancel`'s own function): its turn and
  jobs end, the ledger records `aborted`, the agent is told, its siblings go on. A run stopped already answers
  `stopped: false`; one finished, or whose stop cannot be confirmed (no turn, no job, no sandbox), is refused with
  `fork-cancel-failed` and is never said stopped.
- **Change records** `fork` (a run took a step), routed by its agent like a conversation's, with the
  `conversationId` that sent it out; the ledger and its cursor are otherwise unchanged.

**Deliverables and desktops (INV-2214, part 4).** `client-api/deliverables.ts`, `client-api/desktops.ts`;
the socket's gate is the server's upgrade handler calling the API's (`clientDesktop`, one function). Operations:
`GET /deliverables/{id}` (`files:read`), `GET /deliverables/{id}/content?link=` (no credential: the link is one),
`POST /desktops/{agentId}/tickets` (`desktop:view`). What was decided here:

- **A deliverable is the copy the host kept** when it was handed over (task-deliverables.ts), read where its
  work may be read — the same sight as `GET /work/{id}`, so a service token reads those of the work its view
  names. `Work.deliverables` lists them with the ids `/deliverables/{id}` takes; `Work.deliverableIds` keeps its
  per-work ids, unchanged.
- **The link** is a random secret held in this process's memory: one file, **five minutes**, and answered only
  while the credential that asked still works and its person may still read the work, so a revoked token or an
  ended device ends its links at once. Not single-use (a player asks for a recording more than once); asked again
  with more than a minute left, the same link, so the read keeps a stable `ETag`. A restart forgets every link.
  The bytes go as the page's download does: `nosniff`, `no-store`, `X-Content-SHA256`, inline only for the types
  the page shows inline (never HTML or SVG), a copy that no longer matches its digest refused (`deliverable-missing`).
- **A desktop ticket** is for one person, one credential, one desktop, one use within 60 seconds, and read-only:
  the socket is joined to the sandbox's view-only stream (`/vnc-ro/`) whatever is asked or sent. `control` is refused
  for every v1 credential (`desktop-control-refused`). The ticket answer is `secret` (memory-only
  replay, `no-store`). Over HTTPS the socket is `/desktop/[b/<box>/]<n>/websockify?ticket=`; through the relay it is
  `/vnc-ro/<n>/websockify?ticket=` on the relay's socket.
- **Desktop clipboard** requires no socket or ticket. The device bearer works over HTTPS or the encrypted relay.
  An empty string clears the clipboard; `pasted: true` confirms direct paste. Clipboard text is `no-store`, with a
  30-second in-memory idempotency window. Use a new key for each intentional read or write.
- **The relay is held to a ticket at every level.** A relay socket never looks like this machine, but at the local
  level the page's own sockets need none; so any socket the relay carries (`relay:<device>`) goes to the client
  gate, is refused without a ticket (`ticket-missing`), and a ticket opens it only for the device it was issued to.
  A relay-paired phone is an ordinary device of the one store, so the rules are the same as over HTTPS.
- **The open stream** is held in `OpenDesktops`, asked again whenever somebody's access changes: it stays while the
  credential works (a device: not ended, its sign-in still its person's) and its person may still enter the box,
  and closes at once otherwise — measured: deleting the device closes its open desktop (`results.test.ts`). It is
  recorded in `desktop-sessions.jsonl` with `via: device:<id>`, and closed after fifteen minutes with nothing moving.

**Push (INV-2326).** `client-api/push.ts` (the operations, the words, the waker), the device store
(`device-credentials.ts`: how each device is woken), `push-gateway/host-dispatch.ts` (what is sent to the
gateway) and `push-gateway/gateway-url.ts` (`AGENTBOX_PUSH_GATEWAY_URL`, read in `config.ts`). Operations:
`PUT /devices/self/push` and `DELETE /devices/self/push` (`devices:manage`, a device credential only:
`device-credential-needed` otherwise); `Device.push` says which of the person's devices are woken. What
was decided here that docs/110 §5 and INV-2215 left open:

- **One home for each part.** INV-2215 had built a second device store (`device-pushes.json`) and a second
  notification ledger (`wake-notifications.json`, holding each wake's title and body) beside a route of its
  own; none was ever mounted or written by a release. They are gone. How a device is woken is a field of
  the device in `devices.json`, so every end of a device — removed, signed out, its person's access ended,
  a refresh token reused — takes it away; and a wake's `seq` is the change record's (`changes.jsonl`),
  so `GET /notifications/{seq}` has one implementation, which works out the words when the phone asks.
- **What wakes a phone**: a new `inbox` record (the page's own "waiting on you", web/decisions.ts, the same
  source `/inbox` reads), and a `work` record of work reaching `done` or `dropped` — once, until it is
  reopened; work already ended when the server starts wakes nobody. A device is woken only when
  `GET /notifications/{seq}` would answer it: an item in its person's inbox, or work its person asked for,
  still ended and readable. Nobody is woken for what they could not read, nor for a question put to
  somebody else in the same sandbox (INV-2329).
- **What is sent**: `[{ to, connId, seq }]` to `<gateway>/v1/push/send`, at most a hundred a request, and
  nothing else — no title, no text, no server address, no name. A gateway that fails is logged
  (`push: change <seq> woke nobody`) and not retried: the phone catches up from `/changes` when it opens.
- **Preferences**, per device, replaced whole by each `PUT`: `level` `needs-you` (the default) or
  `needs-you-and-completions`; quiet hours `quietFrom`/`quietUntil` (`HH:MM`) in `timeZone` (IANA, checked
  when it is set), together or not at all. Turning push off is `DELETE`; there is no `off` level.
- **Quiet hours hold back completions only** (INV-2705, 1.12; was: every wake, through 1.11). What needs the
  person still wakes the phone, and `GET /notifications/{seq}` says `silent: true` so it is shown without
  sound; a completion in quiet hours is dropped and not sent again when they end (`quietCatchUp: none`). The
  classes and what holds each back are one table, docs/101 §2.1.
- **One request is enough** (INV-2704, 1.12): for an inbox item, `Notification` carries the item's own
  `actions`, `stepUpRequired`, `agentId`, `agentName`, `conversationId` and `workId`, taken from the one
  `/inbox` reckoning (absent where the item's are); `work` and `test` carry none. The push is unchanged.
- **Diagnostics and a test wake** (INV-2706, 1.12): `GET /devices/self/push/diagnostics` gives the calling
  device's last 20 wakes of the last 7 days (in memory: a restart starts it again) — `seq`, kind, outcome
  (`sent`, `level`, `quiet-hours`, `not-registered`, `push-off`, `device-not-registered`, `gateway-refused`
  with the gateway's code, `gateway-unreachable`) and a sentence — never a token, the words, or the gateway's
  address. `POST /devices/self/push/test` wakes the device through the same dispatcher, about a `push-test`
  change record that `/changes` and `/events` tell nobody of; its words are kind `test`, to that device only.
- **The event ledger, routines' runs, and urgent wakes** (INV-2712, INV-2711, INV-2695, 1.13): `GET /event-ledger`,
  `GET /event-ledger/{id}` and `GET /routines/{id}/runs` (docs/118 §6); `InboxItem.urgent` and `.event`,
  `Notification.urgent`, `Message.routineId`, `Conversation.routineId`. Wakes gain a third class, `urgent`, which
  nothing holds back and which is never silent; an ordinary needs-you is never held either, only silent in quiet
  hours — the agent's daily allowance caps its unprompted chat messages, not wakes (INV-2795), and the outcome
  `daily-allowance` stays listed but is no longer recorded. Same table, docs/101 §2.1 (`wake-rules.ts`).
- **Cleanup**: a `DeviceNotRegistered` ticket forgets that capability, on whichever device held it; the
  same capability given by a second device moves to it (one app on one phone); a person removed from the
  roster is woken no more at once (their sign-in no longer holds) and their devices end.
- **The gateway**: `AGENTBOX_PUSH_GATEWAY_URL` (environment or `config.json` `env`), LumenBox's own
  (`https://push.lumenbox.com`) when unset. `https://` only — a wake carries the phone's capability — or
  `http://` to this machine. A value that is neither turns push off and says so in the log; the server
  still starts.
- **`Notification.kind` gains `work`**, with `work: { id, state }` and `itemId` the work's id; its words are
  the work's title and its last report (or the state's words in the request's language). Additive: 1.7.
- **The push token is kept as given**, in `devices.json` (0600): it is what a wake is sent to. It is a
  capability for one app on one phone at the gateway, which rate-limits per recipient; it never appears in
  an answer, a log or a change record.

**Starting and switching (INV-2264, 1.18).** `client-api/start.ts`, `client-api/schema-start.ts`,
the routine half in `client-api/ledgers.ts`; the page's side in `web/client-start-access.ts` and
`web/routine-switch.ts`. What was decided here:

- **`POST /conversations` is the page's first message**, not a new kind of conversation: the agent's
  `main` conversation, through the send path every v1 message takes (`clientMessageId` and
  `Idempotency-Key` make it once in 24 hours). A conversation has one agent on this host, so there is no
  list of participants to give: other agents are reached by asking this one, as on the page.
  `forwardedContext` (the share sheet's source app, title, address and forwarded chat messages) reaches
  the agent before the person's words, labelled as material and never as an instruction — the rule a
  quoted chat message follows (`feishu.ts` `quotedPrefix`). There is no `templateId`: a template here
  makes agents, which asks for a box, a name and connectors and stays on the page.
- **`GET /templates` is the shelf, read only** (`template-intake.ts` `shelfLists`); **`GET /skills?agentId=`**
  is what that agent's turn is offered (its box's skills, narrowed by the box's bundles, and those written
  for it alone), each with the words the page's composer puts in a message for it (`useText`). Skills
  carry no argument hints on this host, so none are given.
- **`GET /routines` and `PATCH /routines/{id}`** read and switch what the Automations page does, with the
  visibility `GET /routines/{id}/runs` already had (one function, `routineSeen`): a routine in a box the
  person may not enter, or that wakes an agent they may not read, is 404. `PATCH` takes `enabled` only and
  goes through the page's own Pause and Turn on (`switchRoutine`, `POST /api/schedules/pause|resume`), in the
  box the routine lives in, a driver's (`work:decide`); an id two routines the person sees share (two boxes
  may each have one of a slug) is 404 rather than a guess (INV-2754; since 1.25 each has an id of its own,
  below, INV-2758); turning on one with an unfilled
  placeholder is `409 skill-placeholders`. How often a routine runs is its file's; no host setting is a
  routine's do-not-disturb, so neither is offered.

**Which installation (INV-2751, 1.19).** `web/installation-identity.ts`; the derivation in
`mobile-relay/pairing.ts` (`installationIdOf`). A phone holding pairings with several Macs (docs/123 §3,
shape A) tells them apart by `Meta.installation.id` and shows `Meta.installation.name`. What was decided here:

- **A personal installation's id is its relay host key's fingerprint**, not a minted UUID: `key_` and the
  base64url of the first 16 bytes of SHA-256(`lumenbox-installation/1` || the 32-byte host public key in
  `relay-host-key.json`). That key is the one the pairing QR code's `hostPub` carried and every `Noise_IK`
  handshake proves, so a phone can compute the id from the key it pinned and check what `/meta` says; it is
  the same after a restart and after pairing again, and differs between installations. Only the public key's
  fingerprint leaves the host. The contract package carries vectors (`vectors/installation-id.json`).
- **With phone access off and no key yet, reading the id makes the key** (mode `0600`, as the relay would),
  rather than a second identity file or no id. One key, one id: what a local client read before is what a
  phone reads after phone access is turned on, and turning it off changes nothing. Removing
  `relay-host-key.json` makes a new installation to every phone — as it already did, since no paired phone's
  handshake would succeed.
- **An organisation's id is the server's own**: its own box's id (`box.json`, `registry.box.id`), the
  identifier the server already has, which its connect codes carry and the first screen calls
  `installationId`. No second identifier was made. An organisation does not use the relay, so it has no host key.
- **`name` is a label.** By default the computer's name (`os.hostname()` without `.local`); on an
  organisation the host of its public address, because `/meta` is answered before sign-in and the server's
  own machine name is nobody's business. The Owner or an Admin changes it in Settings → Mine → Phones
  (`POST /api/installation/name`, written to the administration ledger as `installation.rename` first;
  `null` goes back to the default; kept in `installation-name.json`). The id never changes with it.
- **The pairing answer does not carry the id.** A phone pairing with a personal installation already holds
  `hostPub` from the QR code, and the id is a function of it; an organisation's `/meta` is readable before
  sign-in. A field in the pairing answer would only repeat what the phone has. The answer to "what is
  this code?" (`POST /auth/pair/describe`, and its like in the pairing channel) does carry `installation`
  while the code works: it fills a page read before pairing, where a name is the point.

**The boxes a person holds (INV-2752, 1.20).** `client-api/boxes.ts`, `client-api/schema-boxes.ts`. docs/123 §4: a phone
groups by box and switches between them. What was decided here:

- **"Holds" is the page's "yours"**, not "may enter": on an organisation the personal box whose one member the person is
  (first-screen-route.ts `yoursOf`) and the personal computers made for them (personal-boxes.ts), handed-over ones
  included; on a personal installation its one box. A box everyone may enter is not listed — its agents are in `/agents`.
  Nobody else's box is listed, so there is no `GET /boxes/{id}` to answer 404 for.
- **The state is the host's word**, not a new one: a personal computer's record (`provisioning`, `ready`, `failed`,
  `detached`, `deleting`, `interrupted`), and `unreachable` when it is `ready` by its record and the server has no
  connection to it — as the page's list of computers says on Kubernetes. The host keeps no "rebuilding" state a
  server could read (a rebuild is the box command's, box-rebuild.ts), so none is offered.
- **`needsYou` is `/inbox`'s list**, counted by the box of each item's agent (`inbox.ts` `inboxItems`), given only to a
  credential with `work:decide`. An item with no agent counts in no box.
- **`handedFrom`** is the record's (INV-2298): who held it, when, and what became of their sign-ins (INV-2753).

**Files sent in a conversation (INV-2735, 1.21).** `client-api/attachments.ts`, `client-api/schema-attachments.ts`;
the copy is made in `host/tell.ts`. `Message.files` stays a list of names; `Message.attachments` lists the same
files, in the same order and as many, each `{ id, name, sizeBytes?, mimeType?, deliverableId?, unavailable? }`.
Operations: `GET /attachments/{id}` (`chat:read`), `GET /attachments/{id}/content?link=` (no credential). What was
decided here:

- **The bytes are a copy kept as the file was sent**, never the sandbox's file now. Until this the only file an
  agent sends to a person, a Tell's, was read from the sandbox when it went and kept nowhere: the page opens it by
  its path (`/api/file`), so a file rewritten or deleted afterwards was what the page showed or nothing. Now the
  Tell writes each file it carries into the deliverables' store (task-deliverables.ts `writeSnapshot`) under a
  key of the conversation's (`sentFilesKey`), and records the digest and size beside the name in the heard
  record. A deliverable it carries is copied there too: one place answers for every sent file, and a copy is
  written once per content. A copy that cannot be written (a full disk, an unwritable store) never holds the Tell
  back (INV-2768): the words and the file go, the page opens it by its path as before, the host logs why, the
  agent's receipt says the phone cannot open that file, and the record holds the name without a digest — so it is
  listed `unavailable`. Only a file that cannot be read from the sandbox refuses the Tell.
- **The id is the conversation, the digest and the name**, opaque. The copy is looked for under that
  conversation's key only, so an id made up for a conversation the caller reads, with a digest from another,
  opens nothing; and the record is read as the conversation is — an agent out of reach, or a service view
  without conversation text, answers 404 as for `GET /conversations/{id}/messages`. `chat:read`, not
  `files:read`: the file is part of what was said.
- **The link is a deliverable's** (`linkTo`, `linkRefusal`, `sendFile` in deliverables.ts): five minutes, one
  file, the credential and the person's reach of the agent asked again at every use, `X-Content-SHA256`,
  `Content-Disposition`, `no-store`.
- **No copy is `attachment-missing`, 404**, by the record and by its link: a copy lost or no longer matching its
  digest, a file sent before copies were kept, or one whose copy could not be written. The last two are recorded alike
  (no digest) and listed alike, with `unavailable: true` (and
  their `deliverableId` when they were a deliverable, which still opens); a client shows the name. Nothing is left
  out of `attachments`, so it is always as long as `files`.
- **No size question arises**: a Tell refuses a file past 25 MB (the deliverables' and the chat outbox's cap)
  before anything is sent, so every sent file has a copy unless writing it failed.
- **A copy may go, and the message says why (INV-2769, 1.22).** The kept files have an installation limit
  (`keptFilesLimitMB`, docs/05 §2.7a): past it the copies only conversations hold are let go, sent longest ago
  first, and a copy also goes with its agent's records or by a Forget. Such a file is still listed, with
  `unavailable: true` and `unavailableReason` — `not-kept` (sent before copies were kept, or writing the copy
  failed), `space-limit`, or `removed` — an open enumeration a client shows as "other" when it does not know the
  value; its `sizeBytes` stays when it was recorded. The page draws the same reason under the file (`copyGone` on
  its display entry, the same `displayOf`), and the card there opens nothing: the sandbox's file now may not be
  what was sent. A deliverable's own bytes are never let go for space, so a sent deliverable is not affected.
- **The page opens the same copy (INV-2770).** A sent file with a digest opens on the page from
  `GET /api/sent-file?agent=&conversation=&sha256=&name=` (deliverable-routes.ts), which reads through
  task-deliverables.ts `readSent` — the function `/attachments` reads through — so the Mac and a phone open the
  same bytes; no copy there is `attachment-missing`, never the sandbox's file. A deliverable keeps its task's
  route; a file with no digest (sent before 1.21, or its copy not written) still opens by its path (`/api/file`).

**What became of what waited (INV-2707, 1.23).** `client-api/receipts.ts`, `client-api/schema-receipts.ts`. An answered
item leaves `GET /inbox` and the `DecisionAck` was all a phone kept of it. What was decided here:

- **No receipt ledger of its own.** The Mac's dock reads two records and so does this: a work's history read as answers
  to its waits (person-word.ts `settlementsOf`; the dock's line `receiptOf` is the newest of them on the newest wait), and
  the gate's record of every consent answered or ended (consent-record.ts, one reader per record shared with the
  conversation's consent lines). Each answer is a receipt of its own — answered, then sent back, is two — with an id
  derived from the record (the work, the change's time and writer; the approval), so it never changes.
- **`since` is a `/changes` position.** The change ledger gets one `receipt` record per receipt, routed as its item
  (the work, its agent and who asked), never its words; the list pages by those records' `seq`. A time cursor would
  skip a receipt recorded late with an earlier time (an expiry written after the fact, a consent read from the record
  after a restart); a `seq` only rises, so what comes later is listed later (INV-2409). On first start after the
  upgrade the receipts of the last 29 days are recorded once; older ones are past what the ledger keeps.
- **Seen as `/changes` routes it**, with `work:read` — not `work:decide`, which no service token holds: a receipt is a
  record of work, read as its work is (reach.ts: its agent's box, or the person who asked), an approval as its agent
  is, narrowed by a service token's view. Out of sight is 404, as for one that does not exist.
- **The person's words are conversation text**: what they wrote, the files they handed, a refusal's reason and the
  exact text a consent covered come only with `chat:read` and, for a service token, a view with conversation text.
- **The door is what the record names.** A consent's decider says it (`user:<id> device:<id>` is `phone`, `token:` is
  `app`, `channel:` the chat's, none the page — consent-in-thread.ts `whoAnswered`, as the line says it). A work's
  history names the person only: the page writes the identity a person signed in with, which is what a chat writes
  too, and a phone writes their roster id; so a work's receipt claims a door only for the page's own writer (`web`)
  and the host, and leaves it out otherwise rather than guess.
- **Outcomes** use `DecisionAck`'s words where the same thing happened (`allowed`, `denied`, `answered`, `done`,
  `stopped`); `returned`, `closed`, `lapsed`, `expired`, `withdrawn` are what only a receipt sees.

**Each person's unread (INV-2708, 1.24).** `client-api/schema-unread.ts`; read in `client-api/agents.ts` and
`client-api/conversations.ts`. A phone could only keep its own list of what it had shown, lost on the next device:

- **One count, the page's.** `Agent.unreadCount` / `unreadIn` are the sidebar row's `AgentRowFacts` (agent-facts.ts), and
  `Conversation.unreadCount` the same ledger's count for one conversation (host/conversation-state.ts), so the two agree by
  construction. `POST /conversations/{id}/read` writes what the page's `POST /api/agents/viewed` writes, into the same ledger.
  Internal threads (`isHiddenConversation`: background runs, a routine's own conversation, threads between agents) count 0.
- **Unread is each person's.** A look names its reader (the roster id; the page with nobody signed in and the installation's
  one Admin are one reader, as a token minted with nobody signed in is that Admin's, INV-1681). Another member's look clears
  nothing of mine; activity counts for every reader. A reader who has never looked reads the conversation as the ledger had it
  before looks had readers, plus everything since — what was read then was read by everybody.
- **A service token is nobody's reader**: it is told no unread and its mark-read is 404. It is told when a conversation last
  moved, and who said the latest thing.
- **Who said the latest** (`Conversation.latest`) is the last message somebody said — a person, the agent, a teammate, a
  question or a card, never a step, a status or a notice — in `Message`'s own `kind` and `from`, with one line saying what it
  was in the request's language and never its words; that line needs a view with conversation text. It is read again only
  when the conversation's record changed (chat-access.ts), so a list does not reread every record.
- Not here: a change record when somebody looks. A look is one person's; telling every reader of the agent of it would be
  noise, so another device of the same person reads the new count on its next read.

**Two boxes' routines of one slug (INV-2758, 1.25).** `client-api/ledgers.ts` (`routineId`, `routinesNamed`). The scheduler
keeps each box's routine apart (INV-2756, host/routine-ledger.ts), but through 1.24 a routine's v1 id was its slug, so a person
who sees two boxes each with a `daily-report` was listed two equal ids, and `PATCH /routines/{id}` and `…/runs` answered 404
for both. What was decided here:

- **A routine's id is the scheduler's key** (host/routine-ledger.ts `routineKeyIn`): its slug in the installation's own box,
  as before, and `slug@boxId` in any other box — whether or not another routine has its slug, and whoever asks. So an id never
  changes later because a second routine of its slug appeared or because of who is looking, and it is the key a paused
  routine's inbox item names. A slug never holds `@`, so the two forms cannot be confused. Rejected: an id that is the bare
  slug until the caller sees a second routine of it — it kept every old id, but changed an id under a client whenever such a
  routine appeared.
- **Routines in a box other than the installation's own get new ids once, at this upgrade.** That is organisation
  installations with more than one box, and personal installations with an attached second box; an installation with one box
  sees no change. A client holding such a routine's bare slug gets 404 for it (a bare slug names only the own box's routine)
  and reads the new id from `GET /routines`. `Routine.boxId` (new) says which box, in `Agent.boxId`'s terms.
- **Accepted ids**: the routine's id, and `slug@boxId` with the own box's id as an alias for its bare slug, so `{slug}@{the
  agent's boxId}` always reaches a routine. `Conversation.routineId`, `Message.routineId` and `LedgerEvent.routineId` stay the
  slug — they are read without the scheduler — and that form is how a client reaches their routine.
- **A paused routine's inbox item** was `routine-paused:<slug>` for each box's, so two held routines of one slug were one id
  twice. Its id is now `routine-paused:` and the same key: unchanged for the own box, `slug@boxId` for another. The key is the
  same for every person, as the change record needs (`inboxRouting` reckons for everyone at once). `InboxItem.routineId`
  (new) is that key: the routine's id, what `PATCH /routines/{id}` takes to turn it on again.

**Stepping in from a phone (INV-2535, 1.26).** `client-api/schema-intervene.ts`; handled in `client-api/agents.ts` and
`client-api/inbox.ts`. A phone met an agent paused at its spend line, or a long list of small approvals, and could only open
the page. What was decided here:

- **Pause and resume are the page's own** (host/agent-pause.ts, INV-1554): the same record, the same receipt and note to the
  agent, the same act on the administration ledger (`agent.pause`, `agent.resume`, with the person's roster id, role and the
  credential's id). The page lets an Admin do it and so does this; a driver or a viewer is `api-role-needed`, an agent the
  caller does not reach is 404. Resuming a spend-line pause is the same resume: the agent runs on for the rest of the day
  (SpendLimits does not pause it twice in a day) and its line is not raised. A repeat is `unchanged`; `Idempotency-Key`
  replays the first answer.
- **Resuming is stepped up, pausing is not.** Stopping is always safe; resuming lets the agent spend again, so it takes
  the device's proof (decision `resume`, the agent's id as the item), as allowing an outside action does. An Admin's
  script cannot resume.
- **Which inbox items offer `resume`.** `spend-limit` and legacy paused `boundary-probe` items (new matches only notify), while the agent
  is paused still, to an Admin who reaches it; anyone else is offered `open-on-page`. A `paused` item is not an agent pause:
  it is a chain the bus stopped between two agents, and is answered with a message, as before. A pause a person made is
  not an inbox item. Resumed, the spend line's item goes at once (SpendLimits lists only agents still paused), and the
  probes' item stops asking for a decision; `/changes` carries an `agent` upsert for the pause and the resume, and an
  `inbox` delete for an item that needed somebody.
- **`Agent.pause` is said to an Admin only**, as the page's pause list and sidebar tag are.
- **Inbox filters** (`agentId`, `kind`, `decision`, `q`) narrow the same list. With none, the cursor is made for the filters
  `inbox` as before, so an old client's cursor works; with any, the cursor is made for those filters and refused under
  others. `decision=false` lists what is only to read without `include`. `q` matches the title, the detail and the agent's
  name, in any case — never a draft's body or a question's words.
- **Allowing several approvals: per item, not all or nothing.** Each named approval is checked as `POST /approvals/{id}`
  would check it alone, against the fingerprint the client was shown (`InboxApproval.fingerprint`, the gate's own binding),
  and allowed or refused on its own with the reason. All or nothing was rejected: an approval that is allowed is exactly the
  one the person was shown and may allow without a step-up, so allowing it does not depend on its neighbours, and holding it
  back because another in the list was stale would only make the person ask again. What it never does: allow by a filter (an
  empty list is refused), allow anything with `stepUpRequired` (that is answered on its own, with a proof), grant `always`.
  Each allowed one is its own line in the gate's record, naming `user:<person> device:<id>`.
- **Found on the way:** the server's list of items only an Admin is shown asked the roster for the role of the viewer's id
  as a sign-in, so `/api/v1/inbox` — which reads by roster id — never showed an Admin those items. It reads the person by
  either now.

**The contract package (INV-2217).** The document, a real answer of every operation and every
error, the forward-compatibility examples and the relay's vectors go to the phone apps as one
versioned directory, `clients/contract/` (docs/110 §6.1). It sits on the surface ratchet. A change
to the document fails the suite until the package is rebuilt:
- `npm run contract -- --write` after a document change;
- `npm run contract -- --capture` for an operation or a code the package has no real answer for.

Then `node scripts/surface-ratchet.mjs --write-baseline` records the new version.

Step 4 is what a company needs to show the work board to its customers. Steps 5 and 6 can follow
without changing anything a step-4 client relies on — which is the test of whether the design
above is right.
