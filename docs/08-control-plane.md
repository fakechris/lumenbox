<!-- doc: 08-control-plane
     title: Control plane
     family: spec
     status: current
     domain: control-plane
     updated: 2026-11-06
-->
# Control plane

The vendor's plane for hosting many companies: each a tenant, with a box allocated on demand.
One company is not this: it is an organisation installation, a server whose boxes Kubernetes
allocates one per box, with no control plane (docs/95 §6). The person who manages a tenant is
its account holder (账户持有人); the code value is `owner`. Written
before it is built, and marked where it cannot be verified here — there is no cluster, no second
user and no domain in this environment, so anything about scheduling is a design claim rather
than a measured one.

## 1. What the control plane is for, and what it must stay out of

The box already contains the agent runtime. Turn scheduling, agent messaging, tool dispatch and
the transcript all happen inside it ([03-architecture.md](03-architecture.md) §3.2). That is the
property this whole design rests on:

> **The control plane is never in the path of a turn.**

It allocates boxes, authenticates people, meters usage, and takes boxes away. A running turn does
not touch it, so it can be restarted, upgraded, or briefly broken without stopping work that is
already happening. Anything that would put it in the turn path — proxying tool calls, holding
conversation state, brokering agent messages — is out of scope by design, not by omission.

Consequence to accept: while the control plane is down, nobody can get a *new* box, and metering
falls behind. Both are recoverable. A turn dying mid-flight because a scheduler restarted is not.

## 2. The one fact that shapes the rest

**The box never initiates outbound contact.** Verified: `boxd` only listens, and the only
outbound connection anything in the box makes is the orchestrator's call to the model API (and
the egress proxy, when configured). There is no registration, no heartbeat, no phone-home.

So:

- **The broker remembers what it created.** Allocation state lives in the control plane, not
  discovered from the fleet. A box cannot tell anyone who it belongs to, and giving it the ability
  to would mean giving it an identity and an outbound channel — a new attack surface for the one
  container we deliberately do not trust.
- **Everything is pulled.** Health, crash records and usage are read from the box by a collector.
  Nothing is pushed.
- **A box is inert without its record.** Losing the control plane's state orphans boxes: they keep
  running and serving whoever holds their tokens, and nothing knows whose they are. That makes the
  allocation store the one piece of state that must be durable and backed up (§6).

## 3. Components

Each is listed with what a placeholder means, because the point of naming all of them now is that
the seams exist before the implementations do.

| Component | Job | Placeholder version |
| --- | --- | --- |
| **Gateway** | Authenticate a person; route them to their box's UI over TLS | Password list, session cookie, no TLS — **built** |
| **Allocator** | Create, find, stop and destroy boxes for a tenant | `compose`: one container per tenant on this host — **built** |
| **Store** | Tenants, boxes, tokens, quotas, usage | SQLite file behind a repository interface — **built** |
| **Credentials** | Issue box, UI and owner tokens; hold provider keys | Generate and store; keys still passed as env |
| **Model relay** | Give a box a scoped endpoint instead of the real provider key | **Built**: `control up --relay` |
| **Collector** | Pull health, crashes and usage from every box | Poll loop writing to the store — **built** |
| **Metering** | Turn usage into per-tenant totals and enforce budgets | Totals only, no enforcement — **built** |
| **Reaper** | Stop idle boxes, enforce quotas, clean up volumes | Idle timeout only |

The order they become real: Store → Allocator → Gateway → Collector → Metering → Relay → Reaper.
The Relay is last of the substantial ones and it is the one that changes the security posture; see
§7.

## 4. Allocation

### 4.1 The interface

The existing `BoxProvisioner` answers "where is *the* box". A fleet needs one level up:

```ts
interface BoxAllocator {
  readonly kind: "compose" | "kubernetes" | "static";
  allocate(tenant: TenantId, spec: BoxSpec): Promise<BoxHandle>;   // idempotent per tenant
  find(tenant: TenantId): Promise<BoxHandle | undefined>;
  stop(handle: BoxHandle): Promise<void>;                          // keeps volumes
  destroy(handle: BoxHandle): Promise<void>;                        // volumes too
  list(): Promise<BoxHandle[]>;                                     // for reconciliation
}

interface BoxHandle {
  tenant: TenantId;
  id: string;                 // container name or pod name
  boxdUrl: string;            // as reachable from the control plane
  uiUrl: string;              // as reachable from the gateway
  tokens: { box: string; ui: string };
  createdAt: string;
  state: "starting" | "ready" | "stopped" | "gone";
}
```

`allocate` is idempotent per tenant: asking twice returns the same box. That is what makes a
retried request after a timeout safe, and it is the property most likely to be got wrong.

### 4.2 Implementations

**`compose` — first, and enough for a long time. Built and verified.** One container per tenant on
one host, named `agentbox-<tenant>`, with per-tenant volumes `agentbox-<tenant>-work|config|hostd`.
It is a thin layer over the existing `BoxManager`, which already derives those volume names from the
container name — so per-tenant names give per-tenant volumes, and there is no second implementation
of the logic that decides whose work is whose. Ports are ephemeral and read back from Docker rather
than assumed, because two boxes cannot both publish 7777. Limits: one host, no scheduling, no
rolling upgrade. Adequate for tens of boxes and for every part of the design that is not scheduling.

Verified by allocating two real boxes, not by faking Docker. Both came up in about three seconds;
each refused the other tenant's UI token and the other tenant's box token with 401, and refused an
absent token with 401; three volumes per tenant existed and all six were removed by `destroy`. Two
bugs surfaced that the unit tests could not, because Docker was substituted there:

- `127.0.0.1:7777` as an ephemeral publish means "host port 127.0.0.1" and is rejected. Binding an
  address *and* letting Docker choose needs the empty middle field: `127.0.0.1::7777`.
- A box whose desktop is up is not a box a person can use. The orchestrator starts after X, so for a
  second or two the published UI port accepts a connection and nothing serves it — the second box's
  UI refused a request the first box, allocated seconds earlier, had answered. `up` now waits for the
  UI too, counting a 401 as answering for the same reason `box-healthcheck` does.

A tenant name that Docker cannot hold — `北京公司`, `🚀` — falls back to a short hash of the name
rather than being refused. Refusing would mean a system that only serves people whose company name is
spelt in ASCII; the readable name still lives in the store, and this string only has to identify a
container.

**`kubernetes` — built; verified against a fake API server, not yet a real cluster.** A tenant is a
Pod plus a same-named ClusterIP Service, three PVCs (`-work`/`-config`/`-hostd`, mounted at the same
paths Docker uses), and a Secret. `boxdUrl` is `http://<name>.<ns>.svc:1337` — Service DNS never
drifts, so the published-port problem of §4.2a does not exist here and `locate` only ever re-reads
whether the pod is Running. Two tightenings over compose, both forced by the platform: tokens never
appear in the Pod spec (`kubectl describe` shows a pod's env to anyone with read access, so the
box/UI/relay tokens travel in the Secret and arrive via `envFrom`), and every placement decision —
resources, storage, nodeSelector, tolerations, priorityClassName, extra labels — goes through an
injectable `AllocationPolicy` (`src/control/policy.ts`), whose decision lands in the manifest and
the audit log. The default policy is `staticPolicy()`: 4Gi memory, 10Gi per PVC, no scheduling
constraints. The client is a zero-dependency REST wrapper (`src/control/kube-client.ts`):
in-cluster ServiceAccount auth, or a minimally-parsed kubeconfig (token or client-cert; exec
plugins are refused loudly). Deployment manifests live in `deploy/kubernetes/`. An organisation
installation allocates its boxes with this same code, one pod per box rather than per tenant
(INV-1692, docs/95 §3) — the next paragraph — and that use is the first verified on a real cluster.

**One box in a cluster has one home: `src/control/kube-box.ts` (INV-1692).** What a box *is* in a
cluster — the objects above plus a per-box **NetworkPolicy** admitting ingress only from pods
labelled `agentbox/role=control` — and how it is created, waited for (with the platform's reason
when it does not come: `ImagePullBackOff`, `Unschedulable`, …), stopped, destroyed, restarted and
located is `KubeBoxes`. Two callers key it: this allocator per *tenant*, and an organisation
installation's per-*box* driver (`src/box/kubernetes-box.ts`, `AGENTBOX_BOX_BACKEND=kubernetes` on a
server; docs/36 Scene 4), which provisions each box a member takes as its own pod, volumes, Secret
and policy. Every pod carries a launch-config digest (`agentbox/config-digest`: image, plain env,
resources, the Secret by name only), so a pod launched from another configuration is reported as
drifted rather than silently kept (INV-712). The per-box path was run on a real cluster (kind,
Kubernetes 1.37, `scripts/k8s-org-boxes.ts`): two boxes up in 18s; the control-labelled pod reached
both, each box refused the other's token with 401 and could not reach the other at all (with the
policy lifted the same probe answered 200); a pod deleted while the server was down came back on its
volume with its stored token; delete left no object and no volume. The per-tenant allocator shares
that code, but its own end-to-end run — the in-box orchestrator behind the gateway — is still owed.

**`static` — for development.** One box, named by URL, the `attached` provisioner promoted to the
fleet interface. This is what lets the control plane run against a box on a laptop.

### 4.2a A published port is not stable

The bug that cost the most in this section, found by restarting a real box rather than by reading:

**`docker restart` on a container published with an ephemeral port gives it a different host port.**
The boxes carry `--restart unless-stopped`, so a Docker daemon restart or a host reboot re-maps
*every* box at once. Measured: one box moved from host port 32855 to 32857 while the store kept
32855.

The consequence is not a hiccup. The collector polls the stale address, fails, and marks a perfectly
healthy box `unreachable` — permanently, because nothing ever re-reads it. The gateway proxies to a
dead port and serves 502 forever. The tenant's box is bricked with nothing in the logs to say why.

So `BoxAllocator` grows one method:

```ts
reconcile(handle: BoxHandle): Promise<BoxHandle | undefined>;
```

Ask the platform where the box actually is, correct the store, and audit the move. Three cases, and
each of the last two is a way to get this wrong:

- **Moved** → update `boxd_url` and `ui_url`, audit `reconcile.moved`. A gap in that box's metering
  now has an explanation in the audit log.
- **Genuinely absent** → `gone`, freeing the tenant's box slot. Without this the tenant can never be
  given another box.
- **Cannot ask** — the Docker engine is itself down → change *nothing*. Marking every box `gone` on
  the strength of a failed question would destroy the fleet's record at the exact moment nothing can
  be verified.

The collector reconciles *before* writing a box off, because a moved port and a dead box are
indistinguishable from a failed poll. `restart` corrects the address itself rather than waiting for
the next sweep, so the gateway does not serve a 502 in between.

Verified on the real box that exhibited the bug: `agentbox-acme moved to http://127.0.0.1:32857;
corrected`, then `is answering again`, the store updated to 32857, and the gateway back to 200.

There is precedent for this in the codebase, which is the annoying part — the box's own desktop proxy
already carries the comment *"A recreated box means a new host port. One retry with a forced lookup
turns that from a permanent 502 into a hiccup."* The same lesson had to be learned twice.

### 4.3 What a box needs told at creation

The control plane hands a box its identity by environment, because it has no other way to receive
it: `BOXD_TOKEN`, `AGENTBOX_UI_TOKEN`, the provider configuration, and — when the relay exists —
the relay address and a per-box token instead of a provider key. Nothing else. In particular the
box is not told the tenant's name; it does not need it and it should not be able to log it.

## 5. Identity and routing

```
person → gateway ──── session cookie ────► gateway looks up tenant → box handle
                └──── proxy /* ───────────► box UI (with its UI token injected)
```

- The gateway authenticates and holds the session. The box's UI token is never seen by the browser;
  the gateway injects it, the way the web server already injects the box token when proxying a
  desktop.
- One box per tenant, not per agent. Agents share a box and are isolated inside it by desktop and
  by owner token, which is already how it works.
- A tenant is the unit of everything: box, volumes, quota, usage, and eventually network policy.
  Users within a tenant are a later refinement; the schema has the column from the start (§6).

Authentication itself is deliberately unspecified — OIDC, a password list, or an existing
identity provider all fit behind the same seam. What matters is that it produces a tenant id
before anything else runs.

**Built, and verified against a real box.** The session is a signed cookie carrying a tenant id and
an expiry, and nothing else: no session table, so the gateway restarts without logging anyone out,
and no trust in the cookie, because an unsigned cookie holding a tenant id is an invitation to type
someone else's. The identity provider is a password list, and its limits are written into the code
rather than glossed: comparison rather than a slow KDF, no lockout, no second factor. Replace it
before anyone who is not the operator signs in.

Three things the proxy has to get right, each of which fails silently if missed:

- **The client's `Authorization` header is replaced, not merged.** Otherwise presenting another
  tenant's UI token by hand would be forwarded faithfully.
- **`agentbox_ui` is stripped from the forwarded cookie header**, for the same reason — it is the
  box UI's own auth cookie, and a client can set it.
- **The box's `Set-Cookie` is dropped.** It would land on the gateway's origin, where it would then
  be sent to every *other* tenant's box on the next request.

Verified end to end, gateway in front of a container: anonymous request → 302 to the form; a wrong
password → 401 and no cookie; sign-in → a box allocated in 3.4s → the real 29KB application page,
with the box's UI token absent from it; `GET /api/state` → 200; no session → 401; a session with one
byte of the signature changed → 401. The desktop matters most and was checked separately: the
WebSocket upgrade answers `101 Switching Protocols` with a session and `401` without, so the screen
is not reachable without signing in. The `desktopUrl` handed to the page is gateway-relative, so a
browser never learns the box's published port.

Allocation is slow — seconds at best, minutes when an image must be pulled — so a request that
arrives before a box is ready gets a page that retries, not a hung connection. A proxy error marks
the box `unreachable` in the store, because a person's failed request is usually the first thing that
notices a box has died.

## 6. Store

The first place in this system where a real database is the right answer: the questions are
relational and the writes are concurrent.

```sql
tenant(id, name, created_at, state, quota_json)
box(id, tenant_id, allocator_kind, external_id, boxd_url, ui_url, state,
    created_at, last_seen_at, image)
box_token(box_id, kind, value_enc, created_at)         -- kind: box | ui
usage(id, tenant_id, box_id, agent_id, at, model,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
health(box_id, at, ok, degraded, components_json, crashes_json)
audit(id, tenant_id, actor, action, target, at, detail_json)
```

Decisions:

- **SQLite first, behind a repository interface.** One process, one file, no server to operate, and
  `node:sqlite` means no new dependency. The interface exists so Postgres is a second implementation
  rather than a rewrite — the same move that made the box provisioner replaceable.
- **One live box per tenant is a partial unique index**, not a convention. A retried `allocate`
  after a timeout is the normal case, and two boxes for one tenant is two bills; the allocator checks
  first and then relies on the index to refuse a racing second insert, destroying the container it
  just created and returning the winner's box.
- **`usage` is keyed by `(box_id, seq)` and inserted with `or ignore`.** With the collector's cursor
  (§8), at-least-once collection becomes exactly-once storage: a collector that dies mid-batch and
  re-reads cannot double-bill. Verified with an overlapping batch — four rows offered, two stored.
- **`usage` is append-only and never aggregated in place.** Totals are queries. A metering bug then
  loses a report, not the history.
- **Tokens are stored encrypted at rest** (AES-256-GCM), with the key from `AGENTBOX_CONTROL_KEY` or
  minted 0600 beside the database. Not because the store is exposed, but because a database backup
  should not be a credential dump — and note the honest limit: a backup of the whole *directory*
  still is, unless the key comes from the environment.
- **`audit` from the start.** Who allocated, stopped or destroyed what. A control plane without one
  cannot answer the first question asked after an incident.
- **`quota_json` and `components_json` are JSON on purpose.** Their shape will change; a migration
  per experiment is worse than a column that holds a document.

## 7. Credentials

Three exist today and become issued rather than generated locally: the box token, the UI token,
and per-agent desktop owner tokens (which stay inside the box, since the box is what checks them).

The fourth is the interesting one. **Today the provider key lives in the box**, which means an
agent with a shell can read it ([06-deployment.md](06-deployment.md) §9). For a multi-user system
that is not acceptable: it is not the operator's key at risk, it is every tenant's.

**The relay is the answer, and it is small.** The box is configured with a relay URL and a per-box
token; the relay holds the real provider key, checks the token, forwards the request, and records
usage on the way through. Then:

- No provider key ever enters a box.
- Revoking a box's access is deleting one row.
- Usage becomes exact and unforgeable, because it is measured where the request passes rather than
  reported by the thing being billed.

That last point matters enough to change the plan: **once the relay exists, metering should read
from it, not from the box.** Until then, usage is pulled from the box and is only as trustworthy as
the box.

**Built and verified.** `agentbox control up --relay` starts it; boxes are then created with a relay
address and a token of their own, and this machine's provider credentials are *not* passed in.

Design decisions, each because the alternative is worse:

- **The token names the upstream.** A box does not say which provider to use; the relay looks it up.
  So a box cannot reach a provider it was not issued for, or move itself to a costlier model family
  by editing its own configuration.
- **Only `/v1/messages` and `/v1/messages/count_tokens`.** A relay that forwarded arbitrary paths
  would be a general-purpose proxy holding a credential — a far larger blast radius than an agent
  runtime needs. A forbidden path is refused *before* the token is checked, so a valid token cannot
  probe the surface.
- **Streaming passes through byte-for-byte, metered on a copy.** Buffering would break the live text
  and make long turns look like hangs. A parse failure loses a measurement, never a turn.
- **Relay usage has its own table.** The box's report and the relay's observation are two
  measurements of the same traffic; one table with a discriminator invites a total that sums both and
  double-counts. Kept apart, "prefer the relay where it exists" is a choice the meter makes
  explicitly, and it does not sum.

Verified against a real box calling a real model: no provider key in the container's environment,
only its own relay token; the agent answered normally, so the stream survived the hop; the relay
measured 4,052 input / 3 output / 128 cache-read while the box's own log had nothing to report yet;
the meter reported `measuredByRelay: true`; a guessed token got 401 and `/v1/models` got 404.

That run found the bug that would have made all of this decoration: `hostCredentialArgs()` passed
this machine's provider keys into every box unconditionally, so the first relayed box had *both* a
relay token and the real key. The relay worked, usage was measured, and the credential was still
sitting in the container. A fix that leaves the credential in place while claiming to have removed it
is worse than no fix, so the passthrough is now suppressed whenever a relay is configured.

## 8. Collector

A poll loop, because the box does not push (§2).

- Every N seconds per box: `GET /health` (already carries `desktop_health` and `crashes`) and a
  usage endpoint the box will grow as part of R-03.
- Writes `health` rows and appends `usage` rows.
- Marks a box `unreachable` after repeated failures, which is the signal the Reaper and the gateway
  both use — the gateway to tell a person their box is being restarted rather than showing a broken
  page.
- Usage must be pulled with a cursor, not a snapshot: the box keeps an append-only record and the
  collector remembers its offset, so a collector that was down for an hour catches up instead of
  losing an hour.

**Built, and verified against a real box doing real work.** The cursor lives in the store rather than
in the collector's memory, so a restarted collector resumes instead of replaying — and replaying
would be harmless anyway, which is the point of keying rows by the box's own sequence number.

Boxes are polled concurrently and each failure is recorded rather than thrown: a fleet where one dead
box stops metering for everyone is worse than no metering, because it looks like it is working. A box
is marked `unreachable` only after repeated silence — a restart is not a verdict — and a box that
answers again is un-marked automatically, or a transient fault becomes a box nobody ever un-marks and
a reaper that keeps restarting something healthy. `stopped` and `gone` boxes are not polled at all;
polling them would manufacture failures and then act on them.

The end-to-end run: a box allocated by the compose allocator, an agent created and given a prompt
through the box's own API, one real model round (4,058 input, 1 output, 133 cache-read) appearing in
`usage.jsonl`, collected into the store by the next sweep, and the meter reporting the tenant over its
1,000-token quota. The following sweep stored zero rows and left the totals unchanged. `/api/usage`
answers 401 without a token, so the collector's credential is doing something.

Two things that run found:

- **The image was stale.** `/api/usage` returned 404 because the bundle inside `agentbox/box:latest`
  predated R-03. Fixed the way this project fixes box problems — rebuild the image from the
  Dockerfile — not by patching a container.
- **The collector said so.** A box that is healthy but whose usage cannot be read is a box spending
  money invisibly, and it logged `usage unavailable (HTTP 404)` rather than reporting a comfortable
  zero. That is the whole reason R-02 and R-03 were done before this.

## 8a. Tracing

Usage metering answers "what did it cost"; it cannot answer "what did this turn actually do". For
that the turn engine emits one OTLP span per main-loop attempt (`chat agentbox`: model, round, attempt, latency,
token usage, error), all of a turn's rounds sharing one trace id, POSTed as OTLP/HTTP JSON to any
collector that speaks it (an opik deployment is the intended one). The exporter is hand-rolled in
`src/host/trace.ts` — the protocol is one POST — and fire-and-forget: a dead collector costs the
turn nothing, which is the same discipline as the webhook notifier.

The one-based `agentbox.attempt` counts requests within a round, including a provider switch.
It resets on the next round. It is independent of the retry budget. Failed spans report
`error.type` and a numeric HTTP status when available. The status message is always
`Operation failed` because a provider error can echo the prompt or credentials.

For each main-loop attempt, `gen_ai.usage.input_tokens` includes uncached input, cache reads
and cache writes. The two `agentbox.usage.cache_*` token counts are breakdowns. Do not add
them to that total or sum the same request across host and provider spans. Missing cache
counts are omitted. If a provider reports uncached input and omits a cache count, the
exported sum covers only the known components and can understate the total. A provider
that reports an inclusive count without a breakdown keeps that total. The usage ledger keeps separate pricing classes and remains the source
for costs because trace delivery is best effort.

Off by default, configured three ways, first one wins:

1. `PUT /api/admin/settings` with `{ "traceUrl": "http://opik:8080/api/v1/private/otel" }` —
   owner-only, audited, stored in the `setting` table, and picked up by boxes created after the
   change (a running box is told its environment once, at creation, so restart it to apply).
2. `AGENTBOX_TRACE_URL` on the control plane — the seed the admin setting overrides.
3. `AGENTBOX_TRACE_URL` on a plain local box (no control plane) — forwarded like the provider keys.

With none of them there is no tracer object at all, and the turn loop's `deps.tracer?.` is the
entire cost of the feature.

### Local model call inspector

The local index is independent of export. It keeps identifiers, model names, timings,
token counts and context diagnostics without message bodies. It rotates at 2 MiB and keeps
one previous file. Deleting a conversation does not erase individual index rows. A failed
write marks only its turn in a bounded in-memory list. An unreadable file can affect any query.

Choose Call details on a message with a turn ID or open the reply timestamp to inspect main-loop attempts and explicitly linked summary,
memory selection, pitfall extraction, automatic review and work brief calls. A request that
failed before reporting tokens still has an attempt. An unfinished entry has unknown outcome.
First text measures the first visible text fragment. Tool-only output has no such measurement.
Auxiliary calls have no recorded bodies or main-loop round number. Maintenance spanning several
turns and other calls without a reliable conversation and turn are not assigned by proximity.

Use Capture beside the model picker or the + menu to opt into capture for one ordinary message. It queues separately without interrupting
the current turn. Sending another message immediately can interrupt a capture in progress.
For a work brief, a request deadline appears as a timeout and an explicit stop as cancellation.
Capture is off by default. The host retains up to 32 calls across all users
in memory until ten minutes after admission, including queue time. Restart discards captures.
In organisations only the original requesting owner with current access can inspect the fields.
An admin can record their own agent. Ownership follows the sole member of the sandbox or,
otherwise, the unique eligible member whose home agent this is. Admin access alone does not grant capture.
The host checks access again on read. Selected fields include model, output limit, system and
message text, tool names and visible response text. Each projection is redacted and limited to
32,768 UTF-16 code units. Headers, endpoint configuration, attachments, reasoning blocks,
tool arguments and tool results are omitted. Free text can still contain private data.
Local capture does not enable export or reconstruct older messages.

## 9. Failure model

| Failure | Effect | Recovery |
| --- | --- | --- |
| Control plane down | No new boxes; metering falls behind; existing work continues | Restart; collector catches up by cursor |
| Store lost | Boxes orphaned: running, serving whoever holds their tokens, owned by nobody | Backup; reconcile from `allocator.list()` and re-adopt by name |
| Box unreachable | That tenant cannot work | Reconciled first — a moved port looks identical to a dead box; then the reaper restarts it, volumes preserving the data |
| Box's port moved | Stored URL is stale; every poll and proxy fails | `allocator.reconcile()` re-reads it. Without this a restart is permanent death (§4.4) |
| Box destroyed with volumes | That tenant's work is gone | Explicit action only, audited |
| Relay down | No agent can call a model; boxes idle | Restart; nothing lost |
| Gateway down | Nobody can reach their box | Restart; boxes keep running |

The pattern is the same one the box already follows: restart the smallest thing, never recycle a
container to recover a process, and make the loud failure the default.

## 9a. Running it

```
agentbox control up                  # compose allocator, gateway on 127.0.0.1:8080
agentbox control up --allocator static --sweep-seconds 0
agentbox control status              # tenants, boxes, spend, recent actions
```

Loopback by default and no TLS, and it says so on startup: the session cookie is the whole session, so
a TLS terminator has to be in front before anyone signs in over a network. With no
`AGENTBOX_CONTROL_USERS` set it generates one password and prints it once — a control plane that
starts with no credential is how a demo becomes an incident.

Verified as the command, not only as a library: two people signed in, each got their own container
within seconds, `control status` showed both tenants with their boxes and the four audit rows
(`signin`, `allocate`, ×2), the collector's next sweep filled in `last seen`, and stopping the control
plane left both boxes running — they are not children of that process, which is the whole point of the
control plane not being in the path of a turn.

That run found one bug: `--sweep-seconds 5` was ignored and the collector printed "every 15s". The
CLI's value-flag list is an allow-list, so a flag missing from it silently reads as `true` and its
value becomes a positional. That is the second time it has cost time — the first was `web --host`
publishing a port that reached nothing — so the list now carries a comment saying what to do when
adding a flag.

## 10. Deployment shapes

**Development.** Control plane on a laptop, `static` allocator, one box. No gateway; the UI is
reached directly. This is what exists today plus a store.

**Single node.** Control plane and boxes on one host, `compose` allocator, gateway terminating TLS
and proxying. Tens of tenants. Everything in this document except cluster scheduling is exercised
here, which is why it comes first.

**Cluster.** `kubernetes` allocator; boxes are pods with PVCs; the gateway is an ingress; the store
is Postgres. The allocator and the in-cluster deployment exist (`deploy/kubernetes/`), verified
against a fake API server; Postgres and the ingress do not.

## 11. What changes in the box

Deliberately little, which is the test of whether the seams were drawn in the right places:

1. **A usage record the collector can pull with a cursor** (R-03). New.
2. **A health check that covers the orchestrator, not just boxd** (R-02). New.
3. **Provider configuration that can point at a relay** instead of holding a key. The provider
   layer already takes a base URL and an auth style, so this is configuration, not code.
4. **Nothing else.** No tenant awareness, no registration, no outbound identity.

If implementing the control plane requires more than this list, the seams were wrong and the box
should change before the control plane does.

## 12. Order of work

1. ~~R-01, R-02, R-03, R-07 in the box~~ — done. The last two define what the control plane consumes.
2. ~~Store and `static` allocator~~ — done: the control plane running against a laptop box.
3. ~~`compose` allocator and gateway~~ — done: the first real multi-user system, on one host, both
   verified against real containers.
4. ~~Collector and metering~~ — done; enforcement is still open (R-03's remaining half).
5. ~~Relay, and metering moves behind it~~ — done.
6. Reaper, quotas.
7. ~~`kubernetes` allocator~~ — done (§4.2), verified against a fake API server; a run against a real
   cluster is still owed.
