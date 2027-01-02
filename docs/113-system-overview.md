<!-- doc: 113-system-overview
     title: The whole system: who reaches what, what runs where, and where data lives
     family: spec
     status: current
     domain: architecture
     updated: 2026-12-15
-->
# The whole system: who reaches what, what runs where, and where data lives

> [Box authority](130-box-authority.md) takes precedence for permissions inside and
> across Boxes. Verify implementation separately for the version in use.

One page that shows LumenBox running, in four views: **logical** (who and what talks to whom),
**runtime** (five paths that matter, step by step, with the process each step runs in),
**deployment** (the three ways it is installed) and **data** (every class of data, where it lives,
who writes it, how long it stays). It draws and relates; each subject's rules are in the document
linked beside it, and this page does not restate them. It is written for a new engineer and for
a customer's architect, and should take about twenty minutes.

It owns the **architecture**: the parts, their boundaries and the contracts between them. It
replaces docs/03, which described three parts and two topologies before the organisation edition,
Kubernetes, `/api/v1`, phones, the phone relay and push existed; §6 keeps what docs/03 said that
still holds (the isolation boundaries, the outbound-traffic table, the failure model, the desktop
execution contract) and docs/03 stays where it is for its reasoning.

**How to read it.** Every shape and arrow names the file, manifest or document section it comes
from, in the table under its diagram. Where the code could not confirm something it says
**not verified**. *Sandbox* is the product word for what the code calls `box` (docs/112); this
page uses *sandbox* in prose and keeps `box` in code, paths and identifiers.

**At a glance.**

- One server process (`lumenbox web`) holds everything about people and agents: the roster,
  transcripts, memory, tasks, every ledger. It keeps them as files in one directory,
  `AGENTBOX_HOME`. In an organisation that is **one** volume for the whole organisation, `/state`
  (PVC `agentbox-organisation-state`).
- Every sandbox is its own container or pod with **its own** volumes: `work` (what the agents
  made) and `config` (sign-ins and browser profiles). Only a multi-tenant tenant's sandbox, which
  runs its own orchestrator, gets a third, `hostd` (§3.2, §3.3).
- The server drives a sandbox only through its daemon, `boxd`, over HTTP with a bearer token. No
  model key and no channel credential is put in a sandbox, except one started with its own
  orchestrator inside and no model relay (`--with-host`, §3.1); a multi-tenant sandbox gets a
  relay token instead of the key (§3.3).
- People arrive by the page, the Electron app, a phone (`/api/v1`), a chat channel, or the MCP
  side door; every way in meets the same two gates (§1.4) and the same policy gate.
- Nothing listens for chat vendors: DingTalk, Feishu and Telegram are outbound connections.

| Detail | Where |
|---|---|
| People, roles, the two gates | [docs/22](22-domain-model.md) §0, §1a, §2 |
| Personal and organisation installations | [docs/95](95-two-installations.md) §2–§6 |
| Organisation edition, Scene 4 (sandboxes from the structure) | [docs/36](36-enterprise.md) §1 |
| What is stored, file by file | [docs/05](05-data.md) |
| Running it: ports, configuration, backups, TLS, exposure | [docs/06](06-deployment.md) |
| Multi-tenant control plane | [docs/08](08-control-plane.md) |
| Stable surface, `/api/v1`, remote access requirements | [docs/106](106-stable-surface-and-client-api.md) |
| Joining an organisation | [docs/109](109-organisation-onboarding.md) |
| Phones, phone relay, push | [docs/110](110-mobile-clients.md) |
| Administration and its ledgers | [docs/111](111-organisation-administration.md) |
| Kubernetes manifests and their README | `deploy/kubernetes/` |

## 1. Logical view

### 1.1 Context: who and what is outside

```mermaid
flowchart LR
  subgraph people["People"]
    owner["Owner (personal installation)"]
    admin["Admin"]
    member["Member (driver)"]
    viewer["Viewer"]
  end
  subgraph outside["Outside systems"]
    chat["Chat channels: DingTalk, Feishu, Telegram"]
    model["Model providers"]
    backend["A company's back end (service token)"]
    hub["Docker Hub image fakechris/lumenbox"]
    mrelay["Phone relay (wss)"]
    push["Push gateway, then APNs or FCM"]
  end
  phone["Phone apps (lumenbox-ios, lumenbox-android)"]
  lb["LumenBox installation: server plus sandboxes"]
  owner --> lb
  admin --> lb
  member --> lb
  viewer --> lb
  owner --> phone
  member --> phone
  phone -->|"/api/v1 over HTTPS"| lb
  phone -->|"Noise channel"| mrelay
  lb -->|"outbound wss"| mrelay
  lb <-->|"outbound connection, events in, replies out"| chat
  lb -->|"turns"| model
  backend -->|"/api/v1"| lb
  lb -->|"pull image"| hub
  lb -->|"wake: to, connId, seq"| push
  push -->|"wake"| phone
```

| Element | Backed by |
|---|---|
| Owner, Admin, member, viewer | roles and the Owner field: docs/22 §0, §1a; `src/host/principals.ts`, `src/host/installation.ts` |
| Chat channels, each an outbound connection (no inbound port) | DingTalk Stream Mode `src/channels/dingtalk.ts`; Feishu long connection `src/channels/feishu.ts`; Telegram long polling `src/channels/telegram.ts` |
| Model providers | `src/host/provider.ts` (Anthropic SDK, and OpenAI-wire providers through `src/host/openai-wire.ts`) |
| A company's back end | service tokens with a view: docs/106 §4.3; `src/web/client-token-routes.ts`, `src/web/client-api/auth.ts` |
| Docker Hub image | `defaultBoxImage()` in `src/box/docker.ts`; `README.md` (pulls `fakechris/lumenbox`); `deploy/kubernetes/*.yaml` `image:` |
| Phone apps | two repositories outside this tree: docs/110 §1; the contract they vendor: `clients/contract/` |
| Phone relay | client: `src/web/phone-relay.ts` (on only with `AGENTBOX_MOBILE_RELAY`, `src/config.ts` `mobileRelayAddress`); server code: `src/mobile-relay/relay-server.ts`. Where it is operated: docs/110 §3.1 names `wss://relay.lumenbox.com`; no manifest here deploys it — **not verified** |
| Push gateway | client: `src/push-gateway/host-dispatch.ts`, `src/web/client-api/push.ts`; default `https://push.lumenbox.com` (`src/push-gateway/gateway-url.ts`); server code `src/push-gateway/gateway-server.ts`. No manifest here deploys it — **not verified** |

### 1.2 Containers: the processes and what each owns

```mermaid
flowchart TB
  subgraph clients["Clients"]
    electron["Electron app (electron/)"]
    browser["Browser: the page"]
    phoneapp["Phone app"]
  end
  subgraph server["Server process: lumenbox web (src/web, src/host, src/agents, src/channels)"]
    web["Web server and page"]
    api["/api/v1 client API"]
    mcpd["MCP side door /mcp"]
    orch["Orchestrator: turns, tools, policy gate, scheduler"]
    reg["Registry and bus"]
    state[("AGENTBOX_HOME: roster, agents, ledgers")]
  end
  subgraph sandbox["Sandbox: one container or pod per sandbox (docker/box)"]
    boxd["boxd daemon :1337 (src/boxd)"]
    desk["Desktops: X display, VNC, noVNC per agent"]
    vols[("work and config volumes")]
  end
  subgraph cp["Control plane, multi-tenant only (src/control)"]
    gw["Gateway :8080"]
    alloc["Allocator, store, collector"]
    mrel["Model relay :8788 (src/relay)"]
  end
  phonerelay["Phone relay (src/mobile-relay)"]
  pushgw["Push gateway (src/push-gateway)"]
  electron -->|"spawns and loads 127.0.0.1:7777"| web
  browser --> web
  phoneapp --> api
  phoneapp -.-> phonerelay
  web --- orch
  api --- orch
  mcpd --- orch
  orch --- reg
  orch --- state
  orch -->|"HTTP, bearer box token"| boxd
  boxd --- desk
  boxd --- vols
  web -->|"desktop stream proxied"| boxd
  orch -->|"outbound wss"| phonerelay
  orch -->|"wake"| pushgw
  gw -->|"proxy, UI token injected, signed identity"| web
  alloc -->|"create pod"| sandbox
```

| Container | Runs as | Owns | Backed by |
|---|---|---|---|
| Server (`lumenbox web`) | one Node process; on a Mac a child of the Electron app, in an organisation the `agentbox-organisation` Deployment, in the multi-tenant edition `hostd` inside each tenant's sandbox | people, agents, turns, policy, channels, records | `src/cli.ts` (`case "web"`), `src/web/server.ts`, `electron/main.cjs` (`spawn … web --port … --desktop`), `deploy/kubernetes/organisation.yaml`, `docker/box/entrypoint.sh` (`AGENTBOX_HOST_ENABLED`) |
| Registry and bus | inside the server | which agents exist and which sandbox each is in; agent-to-agent messages | `src/agents/registry.ts`, `src/agents/bus.ts` |
| Sandbox and its daemon | a container (Docker) or pod (Kubernetes) from the one image; `boxd` as the unprivileged `box` user | desktops, input, capture, shell, files, browser, recordings | `docker/box/Dockerfile`, `docker/box/entrypoint.sh`, `src/boxd/main.ts`, `src/protocol/index.ts` (`BOXD_PORT = 1337`) |
| Control plane and gateway | `lumenbox control up` | tenants, allocation, sign-in, proxying, usage collection, the model relay | `src/control/main.ts`, `src/control/gateway.ts`, `src/control/store.ts`, `src/control/collector.ts`, `src/relay/server.ts`, `deploy/kubernetes/control-plane.yaml` |
| Phone relay | a separate stateless WebSocket server | pairing phones to a personal Mac with no open port; sees ciphertext only | `src/mobile-relay/relay-server.ts`, `src/mobile-relay/noise.ts`; host side `src/web/phone-relay.ts` |
| Push gateway | a separate stateless HTTP server | turning a `{ to, connId, seq }` wake into an APNs or FCM push | `src/push-gateway/gateway-server.ts`, `src/push-gateway/store.ts` |
| Electron app | the desktop shell on a Mac | supervising the server and the `supervision` process, the window, the tray, organisation connections in the keychain | `electron/main.cjs`, `electron/organisations.cjs`, `electron/keychain.cjs` |
| Phone apps | other repositories | a client of `/api/v1` over HTTPS or the relay | docs/110 §0–§1 |

Three different things are called a relay; they do not share code. The **phone relay**
(`src/mobile-relay/`) carries a phone's encrypted channel to a Mac. The **model relay**
(`src/relay/`) holds a provider key so a tenant's sandbox never does (docs/08 §7). The **egress
relay** (`src/egress/`) opens a sandbox's outbound browsing from the operator's network (docs/06
§3.4, §6.2 below).

### 1.3 Components inside the server

```mermaid
flowchart LR
  subgraph ways_in["Ways in"]
    page["Page and internal routes (src/web/app-html.ts, server.ts)"]
    v1["/api/v1 (src/web/client-api)"]
    side["MCP side door (src/web/mcp-server.ts)"]
    chan["Channel manager (src/channels/manager.ts)"]
    hooks["Webhooks and schedules (src/host/webhooks.ts, schedule.ts)"]
  end
  auth["Who is asking: sessions, tokens, reach (src/web/auth.ts, reach.ts)"]
  subgraph core["Core"]
    bus["Bus (src/agents/bus.ts)"]
    turn["Turn loop (src/host/turn.ts)"]
    tools["Tools (src/host/tools.ts)"]
    gate["Policy gate (src/host/policy.ts)"]
    prov["Provider (src/host/provider.ts)"]
    tasks["Tasks and work (src/host/tasks.ts)"]
  end
  boxclient["Sandbox client (src/box/client.ts)"]
  ledgers[("Ledgers (src/host/jsonl.ts, admin-ledger.ts, change-ledger.ts)")]
  page --> auth
  v1 --> auth
  side --> auth
  chan -->|"channel identity and role"| bus
  auth --> bus
  hooks --> bus
  bus --> turn
  turn --> prov
  turn --> tools
  tools --> gate
  gate -->|"allow"| boxclient
  turn --> tasks
  gate --> ledgers
  tasks --> ledgers
  chan --> ledgers
```

| Component | What it decides | Backed by |
|---|---|---|
| Page and internal routes | everything a person does in a browser or the Electron window | `src/web/server.ts`, `src/web/app-html.ts` |
| `/api/v1` | the stable client API: default-deny route table, one schema, OpenAPI | `src/web/client-api/routes.ts`, `schema.ts`, `frame.ts`, `mount.ts`; `docs/api/v1.openapi.json`; docs/106 §4 |
| MCP side door | another installation or a coding tool handing work in with a per-person MCP token | `src/web/mcp-server.ts`, `src/web/mcp-tokens.ts`; docs/95 §5, docs/33 §8 |
| Channel manager | one message in, the addressed agent runs a turn, the reply goes back | `src/channels/manager.ts`, `ingress.ts`, `identity.ts`, `outbox-sender.ts` |
| Webhooks and schedules | turns nobody typed: a routine's URL and secret, a skill's `schedule:` | `src/host/webhooks.ts`, `src/host/schedule.ts` |
| Who is asking | session, installation token, device or service token, gateway identity; what that person may read. A channel message is resolved by the channel manager instead: the sender's channel identity to a roster person, whose role must allow driving | `src/web/auth.ts` (`refusalToDrive`), `src/web/reach.ts`, `src/web/session.ts`, `src/web/gateway-identity.ts`; for channels `src/channels/identity.ts`, `mayDrive` in `ChannelManager.handle` (`src/channels/manager.ts`) |
| Bus | wakes the addressed agent; agent-to-agent texting, never blocking | `src/agents/bus.ts` |
| Turn loop | one agent turn: prompt, model, tool calls, budget | `src/host/turn.ts`, `src/host/turn-budget.ts` |
| Policy gate | may this happen: stop, spend ceiling, wake limits, approval; the audit row before the act | `src/host/policy.ts` |
| Sandbox client | the only way the server touches a sandbox: JSON over HTTP with a bearer token, one WebSocket for the screen | `src/box/client.ts`; `src/boxd/main.ts` |
| Ledgers | append-only JSONL with a declared kind | `src/host/jsonl.ts` (`LedgerKind`), docs/05 §2.4.1 |

### 1.4 The two authority gates

Two checks and no third (docs/22 §0, §2). The **installation** decides who you are and at which
role. The **sandbox** decides what is reachable: a person reaches an agent only if they are a
member of the agent's sandbox. A channel or an agent carries no permission of its own; arriving
through a channel bound to a sandbox makes it reachable and grants nothing.

```mermaid
flowchart LR
  req["Request: page, /api/v1, channel message, side door, desktop socket"]
  outer{"Outer gate: the installation. Who is this, at which role?"}
  inner{"Inner gate: the sandbox. Is this person a member?"}
  agent["The agent and its sandbox"]
  no1["Refused: not one of us, or a viewer instructing"]
  no2["Refused, or 404 on /api/v1"]
  req --> outer
  outer -->|"yes"| inner
  outer -->|"no"| no1
  inner -->|"yes"| agent
  inner -->|"no"| no2
```

| Gate | Backed by |
|---|---|
| Outer: role, sign-in | `src/host/principals.ts` (roles), `src/web/auth.ts` (`refusalToDrive`), `src/web/sign-in.ts` |
| Inner: sandbox membership, also for Admins | `src/box/membership.ts` (`mayEnterBox`, no Admin exception: docs/111 §1), `src/web/reach.ts` |
| `/api/v1` answers 404 outside what the caller may see | docs/106 §4.1; `src/web/client-api/visibility.ts` |

## 2. Runtime view

Five paths, each a sequence diagram. A participant is a process; the table under each diagram
gives the file and function for every step. "Server" is the one `lumenbox web` process: the channel
manager, the bus, the turn loop, the policy gate and `/api/v1` all run in it.

### 2.1 A DingTalk message reaches a person's own agent, and the reply comes back

```mermaid
sequenceDiagram
  participant D as DingTalk
  participant C as Server: DingTalk channel
  participant M as Server: channel manager
  participant R as Server: chat route
  participant B as Server: bus and turn loop
  participant X as Sandbox: boxd
  C->>D: open Stream Mode connection (outbound wss)
  D->>C: message frame
  C->>D: ack
  C->>C: identity dingtalk:staffId, ingress.jsonl arrived
  C->>M: handle(message)
  M->>M: may this person drive? messages.jsonl admitted
  M->>R: route: home agent, else default agent
  R-->>M: the person's own agent
  M->>B: ask, then sendFromUser, inbox.jsonl
  B->>X: tool calls over HTTP, bearer box token
  X-->>B: results
  B-->>M: reply text
  M->>D: sessionWebhook, or REST send
  M->>M: sent/conversation.jsonl
```

| Step | Process | Backed by |
|---|---|---|
| Outbound Stream Mode connection, ack per frame | server | `DingTalkChannel.connect`, `receive` in `src/channels/dingtalk.ts` |
| Arrival recorded | server | `Ingress.arrived` in `src/channels/ingress.ts` (`ingress.jsonl`) |
| May this person drive, admitted | server | `ChannelManager.handle` in `src/channels/manager.ts`; roles from `src/host/principals.ts`; `Messages.admitted` in `src/channels/messages.ts` (`messages.jsonl`) |
| Their own agent: the home agent if they may still enter its sandbox, "preparing" while it starts, else the channel's default agent | server | `ChatRoute.route` / `unnamed` in `src/host/chat-route.ts`; home agent set by `ensureHomeAgent` in `src/host/member-agent.ts`; docs/109 §4 |
| A board task, then the turn | server | `runTask` in `src/channels/manager.ts`; `Orchestrator.prompt` in `src/host/orchestrator.ts`; `AgentBus.sendFromUser` in `src/agents/bus.ts` (`inbox.jsonl`); `runTurn` in `src/host/turn.ts` |
| Tools in the sandbox | server → boxd | `src/box/client.ts` → `src/boxd/main.ts` |
| Reply out | server | `DingTalkChannel.sendToChat` / `transmit` (session webhook, else REST `groupMessages/send`, `oToMessages/batchSend`) in `src/channels/dingtalk.ts` |
| Reply recorded | server | `recording()` in `src/channels/sent-ledger.ts` (`sent/<conversation>.jsonl`) |

Feishu (long connection, vendor SDK) and Telegram (long polling) take the same path from
`ChannelManager.handle` on. No channel needs an inbound port.

### 2.2 A tool call that needs approval

```mermaid
sequenceDiagram
  participant T as Server: turn loop
  participant G as Server: policy gate
  participant P as Person: page, phone or chat
  participant A as Server: answerApproval
  participant B as Server: bus
  T->>G: check(tool call)
  G->>G: policy.jsonl checked, approval-requested
  G-->>T: not allowed yet, approval id
  T->>T: turn ends waiting_confirmation, turn-steps.jsonl
  G->>P: page event, chat card, inbox item and push wake
  P->>A: allow once or session, or deny
  A->>G: grant or deny, policy.jsonl approval-granted
  A->>B: deliverSystem: go ahead
  B->>T: new turn retries the call
  T->>G: check again
  G-->>T: allowed, approval-used
```

| Step | Process | Backed by |
|---|---|---|
| The gate is asked before the tool runs | server | `dispatchTool` in `src/host/tools.ts` → `PolicyGate.check` in `src/host/policy.ts` |
| The audit row before the act | server | `policy.jsonl` written durably in `src/host/policy.ts` |
| The turn does not block; it ends waiting | server | `finish("waiting_confirmation")` in `src/host/turn.ts`; open step in `src/host/resume.ts` (`turn-steps.jsonl`) |
| "Waiting on you" | server | `attentionFor` in `src/host/attention.ts` via `decisionsFor` in `src/web/decisions.ts`; page `GET /api/attention`; `/api/v1` `GET /inbox` in `src/web/client-api/inbox.ts`; the change ledger noted every 5 seconds (`noteInbox` in `src/web/client-api/mount.ts`); chat card `channels.notifyApproval` in `src/channels/manager.ts` |
| Decided on the page or a phone | server | `POST /api/approve`, `/api/deny` and `POST /api/v1/approvals/{id}` (`decideApproval` in `src/web/client-api/inbox.ts`, refuses `always`, checks step-up) → `answerApproval` in `src/web/approval-answer.ts` |
| The agent goes on | server | `deliverSystem` in `src/web/approval-answer.ts`; after a restart a parked turn resumes (`continueParked` in `src/host/orchestrator.ts`) |
| Expiry | server | 24 hours; stopping the work withdraws its approvals sooner: `src/host/approval-wait.ts`, `src/host/work-control.ts` |

A decision made in a chat (a card button or a one-word reply) does **not** take this path today: it
calls `policy.grant` / `deny` directly with the decider `"channel"` and asks the person to send another
message (`answerApproval` dep in `src/web/server.ts`). Filed as INV-2342.

### 2.3 An Admin activates a member on Kubernetes, until "assistant ready"

```mermaid
sequenceDiagram
  participant AD as Admin's browser
  participant S as Server: activation
  participant Q as Server: sandbox queue
  participant K as Kubernetes API
  participant X as Member's sandbox pod
  participant CH as Chat channel
  AD->>S: POST /api/activations/person
  S->>S: activations.jsonl, principals.json person
  S->>Q: queue the member's sandbox
  Q->>S: personal-boxes.sqlite provisioning
  S->>K: Secret, 2 PVCs (work, config), Service, NetworkPolicy, Pod
  K-->>S: Pod Ready (polled, up to 5 minutes)
  S->>X: attach, members = the member
  S->>S: home agent created in that sandbox
  S->>CH: your assistant is ready
  S->>S: activations.jsonl told
```

| Step | Process | Backed by |
|---|---|---|
| Admin only, organisation only | server | `activationRoute` in `src/web/activation-routes.ts` |
| The person on the roster with the channel identity | server | `activatePerson` in `src/web/activation-routes.ts`; `src/host/activations.ts`; `enrol` in `src/host/enrolment.ts` |
| Sandboxes queued, three starting at a time; default "at activation" only where sandboxes are a cluster's | server | `AutoPersonalBoxes` (`STARTING_AT_ONCE`, `personalBoxAt`) in `src/host/auto-personal-box.ts` |
| The sandbox record | server | `PersonalBoxes.create` in `src/host/personal-boxes.ts` (`personal-boxes/personal-boxes.sqlite`, `<id>.token`) |
| The Kubernetes objects, policy before pod | server → API | `KubernetesBoxDriver.start` in `src/box/kubernetes-box.ts` → `KubeBoxes.create`, `waitReady` in `src/control/kube-box.ts` |
| Attached with the member as its only member | server | `attach` in `src/web/server.ts` (`new PersonalBoxes`) |
| The agent | server | `MemberOnboarding.boxReady` in `src/web/member-onboarding.ts`; `ensureHomeAgent` in `src/host/member-agent.ts` |
| Told | server → channel | `AssistantReady.tell` in `src/host/assistant-ready.ts`; words `activation.ready` in `src/i18n/messages.ts` |
| States the Admin sees: queued, starting, ready, failed with the platform's reason, quota, not told | server | `progressOf` in `src/web/activation-progress.ts`; `GET /api/activations/progress` |
| What the member sees meanwhile: "preparing" on the page and in chat | server | `AutoPersonalBoxes.view`; `GET /api/setup` in `src/web/first-screen-route.ts`; `agent.preparing` in `src/i18n/messages.ts` |

### 2.4 A phone signs in, syncs and is woken

```mermaid
sequenceDiagram
  participant PH as Phone app
  participant S as Server: /api/v1
  participant V as Chat vendor sign-in
  participant PG as Push gateway
  participant N as APNs or FCM
  PH->>S: POST /auth/oauth/start, S256 challenge
  S-->>PH: sign-in address
  PH->>V: sign in through the channel's vendor
  V->>S: callback
  S-->>PH: redirect with one-use code, 60 s
  PH->>S: POST /auth/oauth/exchange, verifier
  S-->>PH: access 15 min, refresh rotating
  PH->>PG: register native token
  PG-->>PH: LumenPushToken
  PH->>S: PUT /devices/self/push
  S->>S: something waits: changes.jsonl seq
  S->>PG: to, connId, seq
  PG->>N: generic wake, no content
  N->>PH: wake
  PH->>S: GET /notifications/seq, GET /changes?since
```

| Step | Process | Backed by |
|---|---|---|
| PKCE start, S256 only, app redirect only | server | `startOAuth` in `src/web/client-api/auth.ts`; `DeviceSignIns.start` in `src/web/device-sign-in.ts` |
| Through the channel's vendor | server | `doorSignInHandler` in `src/web/door-sign-in.ts` |
| Code exchange, verifier checked | server | `exchangeOAuthCode` in `src/web/client-api/auth.ts`; `DeviceSignIns.exchange` |
| Messages about joining, and the page that waits | server | `JoinNotices` in `src/web/join-notices.ts`; `src/web/join-wait-page.ts`; wired in `src/web/joining.ts` |
| A phone waiting to be let in | server | `checkJoinRequest` in `src/web/client-api/auth.ts`; `JoinWaits` in `src/web/join-waits.ts` |
| Device tokens: access 15 minutes, refresh rotating | server | `DeviceStore.signIn` in `src/web/device-credentials.ts` (`devices.json`, `tokens.jsonl`) |
| Push registration | phone → gateway | `POST /v1/devices/register` in `src/push-gateway/gateway-server.ts` |
| The capability kept on the device | server | `setDevicePush` in `src/web/client-api/push.ts` |
| Wake sent by the server, no credential but the capability itself | server → gateway | `wakeDevices` in `src/web/client-api/push.ts`; `sendWakes` in `src/push-gateway/host-dispatch.ts` |
| No content passes the gateway | gateway | schema refuses `title`, `body` and the rest in `src/push-gateway/gateway-server.ts` |
| Words fetched from the server; sync from the ledger | server | `getNotification` in `src/web/client-api/push.ts`; `getChanges` in `src/web/client-api/sync.ts`; `ChangeLedger` in `src/web/client-api/change-ledger.ts` (a `since` older than kept answers `reset`) |

A personal Mac has no address a phone can reach. There the phone pairs by QR code, and every
`/api/v1` call above goes through the phone relay inside a `Noise_IK` channel the relay cannot read,
to the same handlers (`startPhoneRelay` in `src/web/phone-relay.ts`, `src/mobile-relay/relay-server.ts`;
docs/110 §3).

### 2.5 Watching a desktop

```mermaid
sequenceDiagram
  participant PH as Phone or page
  participant S as Server
  participant X as Sandbox: boxd
  participant V as Sandbox: x11vnc view-only
  PH->>S: POST /api/v1/desktops/agentId/tickets, mode view
  S->>S: may this person see that agent? one-use ticket, 60 s
  S-->>PH: path with ticket
  PH->>S: WebSocket upgrade with ticket
  S->>S: spend ticket, check box and display, desktop-sessions.jsonl opened
  S->>X: upgrade /vnc-ro/n, bearer box token
  X->>V: view-only noVNC port
  V-->>PH: screen frames through server
  S->>S: access ends or idle: close, desktop-sessions.jsonl closed
```

| Step | Process | Backed by |
|---|---|---|
| Ticket, view only from `/api/v1` | server | `issueDesktopTicket`, `ClientDesktopTickets` in `src/web/client-api/desktops.ts` (refuses `control`) |
| The page's own tickets; the role picks `/vnc` or `/vnc-ro` | server | `DesktopTickets` in `src/web/desktop-streams.ts`; `desktopRouteOf` in `src/web/server.ts` |
| Ticket spent at the upgrade; upstream always `/vnc-ro/` | server | `ClientDesktopTickets.admit` in `src/web/client-api/desktops.ts`; `server.on("upgrade")` in `src/web/server.ts` |
| Recorded | server | `desktop-sessions.jsonl` in `src/web/desktop-streams.ts` |
| boxd checks the server's `BOXD_TOKEN`, maps the path to a port | boxd | `upgrade` handler, `parseVncPath`, `vncPortOf` in `src/boxd/main.ts` |
| Input is refused by the VNC server itself | sandbox | `x11vnc … -viewonly` in `docker/box/start-display` |

Who may watch is decided in the server; boxd authenticates only the server's hop. The view-only
stream cannot send input because the sandbox's VNC server for it is started view-only.

## 3. Deployment view

Three ways it is installed, from one image (`docker/box/Dockerfile`, which also carries the CLI at
`/opt/hostd/hostd.mjs`). Ports are from `src/protocol/index.ts` and docs/06 §2.

### 3.1 The personal installation: one Mac

```mermaid
flowchart TB
  subgraph mac["The Owner's Mac (loopback only)"]
    subgraph app["Electron app (electron/main.cjs)"]
      win["Window and tray"]
    end
    srv["lumenbox web --desktop on 127.0.0.1:7777"]
    sup["lumenbox supervision"]
    home[("~/.agentbox: the server's state")]
    logs[("~/Library/Logs/LumenBox: server.log, supervision.log")]
    subgraph engine["Docker engine"]
      subgraph ctr["Container agentbox-box"]
        boxd["boxd :1337, published to 127.0.0.1 on an ephemeral port"]
        vnc["Desktops: VNC :5900+N, noVNC :6080+N, view-only :6180+N, container loopback"]
      end
      vw[("Volume agentbox-box-work at /home/box/work")]
      vc[("Volume agentbox-box-config at /home/box/.config")]
    end
  end
  app -->|"spawns, restarts on exit 75"| srv
  app -->|"spawns"| sup
  srv --- home
  srv -->|"bearer box token"| boxd
  sup -->|"side-door token"| srv
  ctr --- vw
  ctr --- vc
  srv -.->|"optional, outbound wss"| prelay["Phone relay"]
  srv -->|"outbound HTTPS, the Owner's key"| model["Model provider"]
  srv -->|"outbound"| chat["Chat channels"]
```

| Element | Backed by |
|---|---|
| Electron spawns the server on `127.0.0.1:7777`, and `supervision` beside it | `electron/main.cjs` (`PORT`, `spawn(… "web", "--port", …, "--desktop")`, `startSupervision`); `src/supervision/main.ts` |
| Logs in `~/Library/Logs/LumenBox`, rotated at 5 MB to one `.1` | `electron/shell-logs.cjs` (`logsDir`, `serverLog`) |
| `~/.agentbox` | `agentboxHome()` in `src/config.ts`; docs/05 §2 |
| Two named volumes, `<container>-work` and `<container>-config`; a third, `<container>-hostd`, only when the orchestrator runs inside (`--with-host`) | `runArguments()` in `src/box/docker.ts` |
| boxd published on loopback | `boxdPublication()` / `publishAddress()` in `src/box/docker.ts`; docs/06 §2 |
| Per-desktop ports stay inside the container and are proxied through 1337 | `NOVNC_BASE_PORT`, `NOVNC_VIEW_ONLY_BASE_PORT`, `VNC_BASE_PORT` in `src/protocol/index.ts`; docs/06 §2 |
| The phone relay is off unless `AGENTBOX_MOBILE_RELAY` is set | `src/config.ts` `mobileRelayAddress`; `src/web/phone-relay.ts` |
| Exposure level **local** (a loopback bind) | `src/web/exposure.ts`; docs/106 §5 |

Credentials: the model key and channel app credentials are on the Mac, in the server's
configuration and environment; the sandbox gets only `BOXD_TOKEN`
(`runArguments()` passes the provider credential only with `--with-host` and no relay). Outbound
traffic from the sandbox leaves directly unless an egress relay is named (§6.2).

### 3.2 An organisation on Kubernetes

```mermaid
flowchart TB
  people["Members' browsers, Electron, phones"]
  subgraph cluster["Kubernetes cluster, namespace agentbox"]
    ing["Ingress with TLS (yours; example in deploy/kubernetes/README.md)"]
    svc["Service agentbox-organisation :7777"]
    subgraph dep["Deployment agentbox-organisation, replicas 1, Recreate"]
      web["Pod: node /opt/hostd/hostd.mjs web, :7777, label agentbox/role=control"]
    end
    pvc[("PVC agentbox-organisation-state at /state, 20Gi as shipped")]
    sec["Secret agentbox-organisation-env: channel app credentials"]
    subgraph m1["One member's sandbox (repeated per member)"]
      pod1["Pod box-name: boxd :1337, UI port :7777 unused"]
      np1["NetworkPolicy: ingress only from agentbox/role=control"]
      s1["Service box-name :1337, :7777"]
      t1["Secret box-name-tokens: BOXD_TOKEN"]
      w1[("PVC box-name-work 10Gi")]
      c1[("PVC box-name-config 10Gi")]
    end
  end
  people -->|"HTTPS"| ing
  ing --> svc
  svc --> web
  web --- pvc
  sec -.->|"envFrom"| web
  web -->|"Kubernetes API: create pod, PVCs, Secret, Service, policy"| m1
  web -->|"plain HTTP in cluster, bearer box token"| s1
  s1 --> pod1
  pod1 --- w1
  pod1 --- c1
  web -->|"outbound"| ext["Model provider, DingTalk, Feishu"]
  pod1 -->|"egress open"| inet["The internet"]
```

| Element | Backed by |
|---|---|
| One server, `replicas: 1`, `strategy: Recreate`, `AGENTBOX_EXPOSURE=private`, `AGENTBOX_BOX_BACKEND=kubernetes` | `deploy/kubernetes/organisation.yaml` (Deployment) |
| **One** state volume for the whole organisation: PVC `agentbox-organisation-state` at `/state` (`AGENTBOX_HOME`), 20Gi as shipped; Admins are told on Settings → Team past 85% and in red past 95% | `deploy/kubernetes/organisation.yaml` (PersistentVolumeClaim); `src/host/disk-watch.ts` (`DISK_WARN`, `DISK_CRITICAL`); sizing in docs/108 §2.4 |
| Channel apps from the environment | `deploy/kubernetes/organisation.yaml` (Secret comment), `deploy/kubernetes/README.md` "The first Admin" |
| Ingress and TLS are not shipped; the README gives one | `deploy/kubernetes/README.md` "TLS and the exposure level" |
| The server pod may manage pods, Services, PVCs, Secrets and NetworkPolicies in its namespace, nothing else | `deploy/kubernetes/rbac.yaml` (Role `agentbox-control`), `organisation.yaml` (RoleBinding) |
| Per member: a Pod, a ClusterIP Service, **two** PVCs (`work`, `config`), a Secret, a NetworkPolicy | `BOX_VOLUMES` and `provisionedBoxDriver()` in `src/box/kubernetes-box.ts`; `VOLUMES` and `manifests()` in `src/control/kube-box.ts` |
| 10Gi per PVC and 4Gi memory by default | `staticDecision()` in `src/control/policy.ts`; `AGENTBOX_K8S_STORAGE`, `AGENTBOX_K8S_MEMORY` |
| The server reaches a sandbox at `http://<name>.<namespace>.svc:1337` | `boxdUrlFor()` in `src/control/kube-box.ts` |
| The NetworkPolicy admits only pods labelled `agentbox/role=control`; egress is left open | `manifests()` in `src/control/kube-box.ts` (`policyTypes: ["Ingress"]`) |
| The sandbox pod mounts no service-account token | `automountServiceAccountToken: false` in `src/control/kube-box.ts` |

**The volumes, plainly.** The organisation has one state volume, `/state`, which every member's
records share (the roster, every agent's transcripts and memory, every ledger: §4). Each member's
sandbox has its own volumes: `work` (what the agents made, `/home/box/work`) and `config` (their
sign-ins and browser profiles, `/home/box/.config`). There is no third: `hostd`
(`/home/hostd/.agentbox`) is the in-box orchestrator's state, and in an organisation the
orchestrator runs in the server pod, not in the sandbox (`fixedEnv` in `provisionedBoxDriver()`
sets no `AGENTBOX_HOST_ENABLED`, and `docker/box/entrypoint.sh` touches the path only with it), so
the driver asks `KubeBoxes` for `work` and `config` alone (INV-2349). A sandbox created before
0.4.14 may still hold a `hostd` claim; it goes with the sandbox's data (`destroy()` in
`src/control/kube-box.ts`) or by hand (docs/releases/v0.4.14.md). What a member's sandbox costs
the cluster is therefore 4Gi memory and 2 × 10Gi storage as shipped; `deploy/kubernetes/quota.yaml`
is sized for 15 members on that basis (31 claims, 320Gi, 64Gi).

Credentials across boundaries: the channel apps' secrets and the model key reach only the server
pod. A sandbox's Secret holds only its own `BOXD_TOKEN` (no relay is configured for an
organisation's sandboxes, so no provider key is in them). The server-to-sandbox hop is plain HTTP
inside the cluster with `BOXD_TOKEN`; docs/106 §5 R7 asks for a verified or pinned certificate
off local, and `src/box/box-tls.ts` pins one where a sandbox is reached over HTTPS — whether R7 is
meant to cover this in-cluster hop is **not verified**.

Single replica: the server (its state is files on one RWO volume) and each sandbox pod. A
member's sandbox survives a server restart (`recover()` in `src/box/kubernetes-box.ts`).

### 3.3 The multi-tenant control plane

```mermaid
flowchart TB
  people["People (password sign-in at the gateway)"]
  subgraph cluster["Kubernetes cluster, namespace agentbox"]
    ing["Ingress with TLS (yours)"]
    subgraph cpdep["Deployment agentbox-control, replicas 1, Recreate, label agentbox/role=control"]
      gw["Gateway :8080"]
      relay["Model relay :8788"]
      store[("/state/control/control.db, SQLite, on PVC agentbox-control-state")]
    end
    psec["Secret agentbox-control: the upstream provider key"]
    ksec["Secret agentbox-control-key: encrypts stored box tokens"]
    subgraph tenant["One tenant's sandbox (repeated per tenant)"]
      tpod["Pod: boxd :1337 and hostd :7777 inside"]
      tsec["Secret: BOXD_TOKEN, AGENTBOX_UI_TOKEN, relay token"]
      tv[("PVCs work, config, hostd")]
    end
  end
  people --> ing --> gw
  gw -->|"proxy, UI token injected, x-agentbox-identity signed"| tpod
  tpod -->|"relay token, not the provider key"| relay
  relay -->|"provider key"| model["Model provider"]
  gw --- store
  psec -.-> relay
  ksec -.-> store
  gw -->|"create pod"| tenant
  tpod --- tv
```

| Element | Backed by |
|---|---|
| `lumenbox control up --allocator kubernetes --relay`, ports 8080 and 8788, one replica, Recreate | `deploy/kubernetes/control-plane.yaml` |
| Store `/state/control/control.db` (SQLite, `node:sqlite`) on `agentbox-control-state`, with the gateway's signing key `identity-key` beside it | `src/control/main.ts` (`join(agentboxHome(), "control")`, `control.db`, `identity-key`), `src/control/store.ts` |
| Tenant pod runs the orchestrator inside (`AGENTBOX_HOST_ENABLED=1`), trusts the gateway's identity | `fixedEnv` in `src/control/kubernetes.ts` |
| Gateway injects the UI token and a signed identity (Ed25519) | `src/control/gateway.ts`, `src/web/gateway-identity.ts` (`x-agentbox-identity`) |
| The tenant's Secret carries a relay token and relay address, never the provider key | `manifests()` in `src/control/kube-box.ts` (`AGENTBOX_BASE_URL`, `AGENTBOX_API_KEY`) |
| The provider key and the token-encryption key | `deploy/kubernetes/control-plane.yaml` (Secrets `agentbox-control`, `agentbox-control-key`) |
| Ships at exposure `local`; Ingress is yours | `deploy/kubernetes/control-plane.yaml` ConfigMap, `deploy/kubernetes/README.md` |
| The control plane is never in the path of a turn | docs/08 §1 |

The control plane and the organisation installation are different products (docs/95 §6): the
first hosts many companies, one sandbox each, with the orchestrator inside the tenant's sandbox;
the second is one company's server with a sandbox per member and the orchestrator outside them.

## 4. Data view

### 4.1 Where data lives

```mermaid
flowchart LR
  subgraph srv["Server: AGENTBOX_HOME, one per installation"]
    s1[("Roster, agents, transcripts, memory")]
    s2[("Tasks, deliverable copies, messages")]
    s3[("Ledgers: policy, administration, sign-ins, tokens, usage, changes")]
    s4[("Secrets: vault.json, config.json, tokens, devices.json")]
  end
  subgraph sb["Each sandbox: its own volumes"]
    w[("work: /home/box/work")]
    c[("config: /home/box/.config")]
  end
  subgraph cpst["Control plane only"]
    db[("control.db: tenants, people, sandboxes, encrypted tokens, usage, audit")]
  end
  layer["Container layer: everything else, gone on recreate or image update"]
  srv -->|"box API"| sb
  cpst -->|"collector pulls usage and health"| srv
```

On a Mac `AGENTBOX_HOME` is `~/.agentbox`; in an organisation it is `/state` on the one PVC
`agentbox-organisation-state`; in a multi-tenant tenant it is `/home/hostd/.agentbox` on that
tenant's `hostd` volume (`docker/box/entrypoint.sh`). docs/05 §1 has the three places and what
destroys each; §2 has the files one by one.

### 4.2 Every class of data

Kinds are the four of docs/05 §2.4.1, declared as `LEDGER_KIND` in the file that writes each ledger
(`src/host/jsonl.ts`): **record** (compaction moves lines to a monthly archive
`<name>.<yyyy-mm>.jsonl`, never loses one), **queue** (settled lines dropped), **state** (one line
per key kept), **feed** (old lines fall off). *Append-only* means a file that never compacts and so
declares no kind. *Export* means `lumenbox audit export` (`src/host/audit-export.ts` for one box;
`--all`, or Settings → Audit, for the whole organisation over a window as one package that
`lumenbox audit verify` checks offline: `src/host/org-audit-export.ts`, `src/host/audit-verify.ts`,
docs/111 §3.1). Paths are
relative to `AGENTBOX_HOME` unless a volume is named.

| Data | Where | Written by → read by | Kind | Retention and export | Sensitivity |
|---|---|---|---|---|---|
| Roster: people, roles, identities, home agent | `principals.json` (0600, replaced whole); `activations.jsonl` | `src/host/principals.ts`, `src/host/activations.ts` → sign-in, reach, channels | JSON document; activations append-only | kept; activations exported; `principals.json` is not (`src/host/audit-export.ts` does not read it) | personal data (names, chat identities) |
| Agents: profiles and configuration versions | `agents/<id>/profile.json`, `agents/<id>/config-versions.jsonl` | `src/agents/registry.ts`, `src/agents/config-versions.ts` → turn loop, page | document; versions append-only | kept | low |
| Transcripts | `agents/<id>/conversation.jsonl`, `conversations/<id>.jsonl`, `.epochs/`; search index `agents/transcript-index.sqlite` | turn loop via `src/agents/registry.ts` → page, `/api/v1`, `ReadHistory` | append-only (compaction changes what the model is sent, not what is stored: docs/05 §2.2.1) | kept, never pruned; exported under `transcripts/` | **high**: everything said to and by an agent; tool results trimmed to 2,000 characters (`DURABLE_RESULT_CHARS`, `src/protocol/index.ts`) |
| Memory | `agents/<id>/memory.jsonl`, `shared-memory/<agentId>.jsonl`, `org-knowledge.jsonl`; edits in `memory-audit.jsonl` | `src/host/memory.ts`, `src/host/org-knowledge.ts` → every prompt | rewritten to the live view past 1,000 lines; org-knowledge record | memory itself not exported; `memory-audit.jsonl` exported | high |
| Tasks (the board) | `tasks.jsonl`; closed tasks after 30 days to `tasks.<yyyy-mm>.jsonl` | `src/host/tasks.ts`, `src/host/task-progress-storage.ts` → board, `/api/v1/work` | state | archives kept; not in the audit export (`src/web/task-export.ts` exports a board) | medium: titles and notes |
| Deliverable copies | `deliverables/<taskId>/<sha256>` beside `tasks.jsonl`, at most 25 MB a file and 50 a task | `src/host/task-deliverables.ts` → `/api/v1/deliverables`, page | content-addressed files | **never pruned**; not in the audit export | high: the work product |
| Channel messages in | `messages.jsonl`; arrivals and decisions `ingress.jsonl` | `src/channels/messages.ts`, `src/channels/ingress.ts` → channel manager, catch-up | messages append-only; ingress record | kept; both exported (messages redacted) | high: what people wrote |
| Channel messages out | `sent/<conversation>.jsonl` (text to 4,000 characters); `cards.jsonl`, `sent-roots.jsonl`, `deliveries.jsonl`, `outbox.jsonl` | `src/channels/sent-ledger.ts`, `card-ledger.ts`, `sent-roots.ts`; `src/host/deliveries.ts`, `outbox.ts` | sent record (never compacted); cards, sent-roots state; deliveries, outbox queue | sent kept, not found in the export | high |
| Results and fetched pages | `results/<yyyy-mm>/…txt`, `fetched/<yyyy-mm>/…md` | `src/host/results.ts`, `src/host/fetched.ts` → the person asking what a tool returned | feed (`KEPT_KIND`) | 90 days (`AGENTBOX_FETCHED_RETENTION_DAYS`); exported, redacted | high |
| Usage | `usage.jsonl`, older rows added up in `usage.jsonl.history.jsonl`; turns `turns.jsonl` | `src/host/usage.ts`, `src/host/usage-history.ts` → the usage page, budgets, the control plane's collector | usage feed; turns record | usage: past 20,000 lines keeps the last 5,000 or 48 hours, whichever is more, and its sums up to 32 MB; the rows and the turns exported, the sums not | low |
| How calls went | `usage.jsonl.calls.jsonl` and its `.previous`, older ones added up in `usage.jsonl.calls.jsonl.history.jsonl` | `src/host/model-calls.ts`, `src/host/call-history.ts` → a turn's detail, the health page | feed | two files of 2 MB and sums up to 32 MB; not exported | low |
| Policy and audit ledgers | `policy.jsonl` (record, archives), `administration.jsonl`, `sign-ins.jsonl`, `desktop-sessions.jsonl`, `vault-audit.jsonl`, `delegate-calls.jsonl`, `network-events.jsonl` (20 MB, one `.1`) | `src/host/policy.ts`, `src/host/admin-ledger.ts`, `src/web/sign-in-limits.ts`, `src/web/desktop-streams.ts`, `src/host/vault.ts`, `src/egress/events.ts` → audit export; docs/111 §3 says which an Admin sees | policy record; the others append-only | kept (archives too); all exported | medium: who did what, addresses; never a credential |
| Tokens and devices | `ui-token`, `tokens/<container>`, `personal-boxes/<id>.token` (plaintext, 0600); `mcp-tokens.json` (hashes); `devices.json` (hashes, push capability); `join-waits.json` (hashes); `join-notices.json` (who the Admins were written to about); `tokens.jsonl` (minted, revoked, rotated) | `src/box/docker.ts`, `src/web/mcp-tokens.ts`, `src/web/device-credentials.ts`, `src/web/token-ledger.ts` → `src/web/auth.ts`, the sandbox client | devices state; `tokens.jsonl` append-only | `tokens.jsonl` exported; `devices.json` not | **secret**: `ui-token` and sandbox tokens open everything they name |
| Change ledger | `changes.jsonl` | `src/web/client-api/change-ledger.ts` → `GET /api/v1/changes`, `/api/v1/events` replay, push `seq` | feed | 30 days and at most 200,000 lines; not exported (it says what changed, not who did) | low: ids only, never a title |
| Vault | `vault.json` (0600, values in plaintext); reads in `vault-audit.jsonl` | `src/host/vault.ts` → host tools or explicitly authorized sandbox commands ([grants](22-domain-model.md)) | document | retired values kept 30 days for redaction; values never exported | **secret** |
| Settings | `config.json` (0600) | `src/config.ts` (`saveConfig`) → everything | document | no history; read by the export only to redact | secret where it holds a key |
| Sandbox records | `agents/boxes.json`; `personal-boxes/personal-boxes.sqlite` | `src/agents/registry.ts`, `src/host/personal-boxes.ts` → provisioning, membership | document; SQLite | kept | low |
| Sandbox work files | volume `work` at `/home/box/work`: work, `skills/`, `chats/<conv>/{inbox,outbox,sent}` (chat uploads land here), `recordings/`, `.jobs/` | boxd (`src/boxd/fs-service.ts`, `src/web/chat-files.ts`) → agents, the page's file routes | files | recordings 14 days or 2,048 MB, ended job logs 7 days or 1,024 MB (`src/boxd/record-service.ts`, `src/boxd/log-retention.ts`); other files kept; `backupVolumes()` in `src/box/docker.ts` | high: the member's work |
| Sandbox sign-ins | volume `config` at `/home/box/.config`: browser profiles, CLI logins, `lumenbox/boxd-token.json` | the agent and the member at the desktop; `src/boxd/token-store.ts` → the same sandbox only | files | kept; carried by `backupVolumes()`, which warns it holds logins (`BACKUP_CARRIES`) | **secret**: the member's own accounts (docs/109 §1) |
| Control-plane store | `control/control.db` (SQLite, WAL), key `control.db.key` or Secret `agentbox-control-key` | `src/control/store.ts` → gateway, allocator, collector | tables `tenant`, `app_user`, `membership`, `box`, `box_token` (encrypted), `usage`, `relay_usage`, `health`, `audit` | kept; its own audit route | secret (sandbox tokens) |
| Phone relay and push gateway | in memory; the Mac keeps `relay-host-key.json`; the gateway's `push_devices` defaults to `:memory:` | `src/mobile-relay/relay-server.ts`, `src/mobile-relay/pairing.ts`, `src/push-gateway/store.ts` | none | not persisted as shipped (no production caller gives the gateway a file) | the relay sees ciphertext; the gateway sees native push tokens |

Logs are not records (docs/111 §3). The server writes to stdout and stderr; the Electron app puts
that in `~/Library/Logs/LumenBox/server.log`, rotated at 5 MB to one `.1` (`electron/shell-logs.cjs`),
beside `supervision.log`; on Kubernetes it is the pod's log, gone with the pod's log retention. In a
sandbox, desktop component logs are in `/tmp` and truncated at 2 MB (`src/boxd/displays.ts`) and the
crash record is `/tmp/agentbox-crashes.jsonl` (`src/boxd/main.ts`); both go with the container.
Anything that must be known later is in a ledger above, not in a log.

### 4.3 What grows in the server's state volume

An **estimate**, reasoned from the code and docs/05, not measured: nothing here reads a live
installation. docs/108 §2.4 holds the sizing table an operator plans with (roughly 5–250 MiB per
person per month by how hard they use it); where the two differ, docs/108 is the one to use.

**Bounded**, whatever the number of people: `usage.jsonl` (5,000 lines or 48 hours) and its sums (32 MB), `changes.jsonl`
(200,000 lines; at a few hundred bytes a line, tens of MB), `activity.jsonl`, the queues and the
state ledgers, `network-events.jsonl` (2 × 20 MB), `results/` and `fetched/` (90 days of tool output
and pages).

**Unbounded**, growing with use and never pruned by the product:

| Grows with | Files | Rough size (assumption stated) |
|---|---|---|
| every turn | transcripts and `.epochs/` | the largest: each tool result is at most 2,000 characters in the transcript, so a turn with ten tool calls is tens of KB; a member at 50 turns a working day is of the order of 1 MB a day, 20–30 MB a month |
| every delivered file | `deliverables/` | up to 25 MB a file, 50 a task; a member who delivers a few documents a day adds MB to tens of MB a day. The largest unknown |
| every message in and out | `messages.jsonl`, `sent/`, `ingress.jsonl` and its archives | small per line (text), linear in messages |
| every decision and act | `policy.jsonl` archives, `administration.jsonl`, `sign-ins.jsonl`, `tokens.jsonl`, `desktop-sessions.jsonl`, `vault-audit.jsonl`, `turns.jsonl` archives, `tasks.<yyyy-mm>.jsonl` | small per line; years of use are MB to hundreds of MB |
| memory and knowledge | `memory.jsonl` (rewritten past 1,000 lines), `org-knowledge.jsonl` | small |

So for an organisation the state volume grows roughly as *members × (transcripts + deliverables)*:
on the assumptions above, 100 active members add of the order of a few GB a month, mostly
transcripts and deliverable copies. The shipped claim is 20Gi (`deploy/kubernetes/organisation.yaml`,
"about 70 people for a year at moderate use"), and the server tells Admins before it fills
(`src/host/disk-watch.ts`). A member's own files and sign-ins are not here: they
are in that member's sandbox volumes, 10Gi each as shipped.

## 5. Seams still open

Carried from docs/03 §7, brought up to date. A seam that is not named gets decided by accident.

- **Sandboxes on a real cluster.** The Kubernetes path (`src/control/kube-box.ts`) is used by both
  the organisation and the control plane and is tested against a fake API server
  (`src/control/kube-client.test.ts`); docs/95 §6 records INV-1692 as the first use that must be
  verified on a real cluster. Whether that has happened is **not verified** here.
- **A shared sandbox on Kubernetes** for members with quota 0: designed, not built (docs/109 §6).
- **Outbound traffic on Kubernetes** is neither enforced nor observed (§6.2).
- **Retrieval** is lexical; the seam is `selectRelevant` (docs/05 §7).
- **Verification of an action's effect**: provenance makes a claim checkable and nothing checks it
  by itself.
- **Anything on the person's own machine** beyond a node (docs/96): no local shell, filesystem or
  keychain for an agent.
- **A second execution surface** beside X11 and pixels (an accessibility-tree executor inside a
  browser) is a second surface, not a replacement.

## 6. What holds across all three, kept from docs/03

docs/03 is superseded by this page; these four parts of it still hold and are restated here so no
current rule lives only in a superseded document. docs/03 §8 ("Why these choices": HTTP and JSON,
a desktop per agent, the filesystem as the database, polling capture) stays there as reasoning.

### 6.1 Isolation, strongest first

1. **The container (or pod).** The only real boundary. The agent has `sudo` inside it and is
   expected to install things; nothing in a sandbox should be anything its owner would not hand to
   the model. This is why an organisation gives each member a sandbox (docs/109 §1).
2. **The desktop.** One X display per agent: separate server, window manager, compositor and VNC
   (`src/boxd/displays.ts`). The desktop interface routes input by display. Separate displays
   cannot isolate processes with root access to the same container.
3. **Desktop ownership.** A desktop is bound to an agent, and boxd refuses computer or exec requests
   for it that carry another agent's token (`src/boxd/display-ownership.test.ts`). It prevents the
   accident, not a determined agent.
4. **Shell environment.** Credentials the agent has no use for are removed from the environment its
   commands inherit (`src/box/secret-env.ts`). Same class as 3.

Inside one sandbox `box` and `hostd` are two users (`docker/box/Dockerfile`) so the orchestrator's
state is out of the agent's way when the orchestrator runs inside; it is not a security boundary,
because `box` has passwordless `sudo`.

### 6.2 Outbound traffic: enforced, observed, or neither (INV-816)

A boundary is *enforced* when the agent, with the `sudo` it has, cannot step around it; *observed*
when the traffic that cooperates is decided and recorded and the rest is not.

| How the sandbox is run | Through the sandbox's proxy | Skipping the proxy | Class |
|---|---|---|---|
| Docker, egress relay named, orchestrator outside (the default once `AGENTBOX_EGRESS_RELAY` is set) | relay: hard denials, allow list, a record per call | **refused by the network**: an internal network with no route out; a gate container forwards the daemon's port in and only the relay's and the web port out (`src/box/box-network.ts`) | **enforced** |
| Docker, relay named, `AGENTBOX_EGRESS_ENFORCE=off` | as above | leaves directly, unrecorded | observed |
| Docker, relay named, orchestrator inside (`--with-host`) | as above | leaves directly: the orchestrator calls its model from the sandbox | observed |
| Docker, no relay named (a personal installation as shipped) | there is no proxy | leaves directly, unrecorded | neither |
| Kubernetes (organisation or control plane) | no egress relay is wired into a pod | leaves directly, except to the inside: the NetworkPolicy's Egress allows DNS, the control plane's pods and the internet without the private, carrier and link-local ranges (`src/control/kube-box.ts`, INV-2368), where the CNI enforces it | enforced for the inside ranges, else neither |
| An attached sandbox, a native environment | whatever that machine's network does | not this installation's to decide | neither |

The row a sandbox is in is printed when it starts (`outbound: confined — …` / `outbound: NOT
confined — …`), read from the engine rather than from the configuration (`describeOutbound`,
`src/box/box-network.ts`). What "enforced" rests on was measured on OrbStack
(`scripts/egress-confinement-check.mjs`): an internal network has no default route and no published
port; root in the sandbox has no `NET_ADMIN`; frames to the gate's MAC for another destination are
not forwarded; a restart brings back the same network, so a gate that is down cuts the sandbox off
rather than opening it. Not covered: a relay with an empty allow list still opens anywhere (recorded,
with the two hard denials), and anything the relay itself may reach.

The sandbox's browser is a row of its own in every one of these (INV-2368): its traffic goes to the
browser's proxy in the sandbox by its launch flags, which a page cannot change, and each stream —
redirect hops, subresources, a script's `fetch` and WebSockets included — is judged where its name
resolves (the relay, or the sandbox when none is named) and the judged address is dialled. Inside
addresses are refused except a private one — every one on a personal installation unless its Owner
keeps to the list, otherwise one an Admin lists in Settings → Sandboxes → Private sites the browser may open — or the relay's allow list names; on Kubernetes the listed addresses are carried
into a NetworkPolicy too (docs/06 §9). That boundary holds
against a page; against the agent's own shell, the rows above are what holds.

### 6.3 Failure model

**Restart the smallest thing that can be restarted, abandon what cannot be kept alive, and never
recycle a container to recover a process**: the container holds the desktops, the browser sessions
and whatever an agent is in the middle of.

| Failure | Response |
|---|---|
| A desktop component dies | boxd restarts it on its next pass; repeatedly, backed off, then abandoned and reported degraded; a flapping compositor is abandoned and the desktop runs without it (`src/boxd/displays.ts`, `src/boxd/component-health.ts`) |
| boxd or the in-sandbox orchestrator dies | restarted in place by the entrypoint with backoff; if neither can stay up the container exits and the restart policy takes over (`docker/box/entrypoint.sh`; `--restart unless-stopped` in `src/box/docker.ts`, `restartPolicy: Always` in `src/control/kube-box.ts`) |
| An unsupervised process dies | recorded by PID 1 (`docker/box/box-init`) |
| The server dies | the Electron app restarts it a bounded number of times (`electron/main.cjs`); on Kubernetes the Deployment does; sandboxes keep running and are found again (`recover()`, `src/box/kubernetes-box.ts`) |
| The sandbox is unreachable | the turn reports it; agents keep reasoning without tools |
| The model API fails | the turn fails and says so; the transcript keeps what happened |
| The control plane is down | running turns are untouched: it is never in the path of a turn (docs/08 §1) |

### 6.4 Desktop execution contract (INV-636, INV-637)

Moved from docs/03; only two words changed to the glossary's.

The host owns intent, policy and desktop authority; boxd owns observation, native dispatch
and bounded readback. Each desktop serializes computer/browser operations while authority
revocation remains immediate. Native element refs are opaque, single-observation tokens,
invalidated by newer/failed observations, input or authority changes. Validate native window
and element identity before input; never resolve an old ordinal against a new tree.

A result separates `progress` (completed prefix and dispatch), `effect` (pixel/DOM changes),
and `verification` (a requested postcondition read back from native/DOM state). Interface
change alone is `observed_change`, not task success. A sent write without a verified
postcondition is `unknown`; a checked mismatch is `failed` with dispatch still `sent`.
Neither authorizes replay of an already completed prefix. `success` remains an executor
compatibility field. Host and daemon share the protocol's outcome projection, including
conservative handling of legacy `confirmed` change signals. Reads may succeed without a
write postcondition. A native expectation names an exact active-window title and/or one
role/name/state target; ambiguous or unreadable targets yield unknown. This verifies only
the stated condition at readback, never an unstated remote transaction.

A browser ref requires its snapshot ID; callers without one refresh or use a current `find`.
Browser target read failure is not proof of disappearance. Returned image metadata identifies
the coordinate space and action boundary. Tree/image coherence uses bounded repeated reads,
not a claim that the OS supplies an atomic screen/tree transaction.

`DesktopDriver` is the boxd-facing execution boundary. The shipped implementation remains
X11 plus AT-SPI; its capability manifest declares Linux, foreground-only semantics and
snapshot refs. Element observations advertise only operations the particular native object
supports. `invoke_element` calls an AT-SPI Action; `set_value` uses EditableText and reads
back the actual text without returning it. Numeric spin controls and password fields do not
advertise this text operation. Neither semantic action falls back to coordinates.

Native accessibility runs in a disposable helper process, outside the Node daemon. A helper
revalidates window/object identity before dispatch, receives values only through stdin, and
is killed on deadline, output overflow or authority revocation. A timeout/crash after input
starts is uncertain delivery, not permission to repeat. No cross-platform backend or second
session/authority registry is introduced.


Before sending a computer write batch or an expectation, `BoxClient` checks the current
health response for desktop contract v1 (snapshot refs, final observation, batch progress)
and any requested native semantic capability. Discovery failure or missing capabilities
refuses the entire batch before dispatch; old sandboxes remain available for read-only inspection.
The check is repeated per call so a previously connected daemon replacement cannot reuse a
cached capability decision. This is preflight discovery, not an atomic lease across a daemon
restart. Upgrade the server and the sandbox image together. Historical write receipts without progress remain
unknown even when a legacy daemon reported failed: its executed prefix is not recoverable.
