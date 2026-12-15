<!-- doc: 10-security-backlog
     title: Security backlog
     family: decision
     status: current
     updated: 2026-11-28
-->
# Security backlog

> **Scope notice.** The credential discussion below records its original context.
> [Box authority](130-box-authority.md) governs sandbox grants today. The historical
> host-only examples cannot rule out explicitly granted business credentials.

Deferred on purpose, in favour of correctness and long-task success. Written down so the deferral is
a decision with a record rather than something nobody got round to. Each item says what is exposed
today, so a deployment decision can be made with the actual facts.

**The one-line summary of where this stands:** a single-operator box on a laptop is fine. A
multi-tenant deployment on a shared host is not yet, and the three reasons are S-1, S-2 and S-3.

## S-1 — Secrets an agent reads land in the transcript in clear

Was R-08 in [07-review.md](07-review.md), and **the relay does not fix it.** The relay stopped the
*provider* key entering a box; it does nothing about a credential the agent reads while working.

An agent that runs `printenv`, reads a config file, or is shown a password in a page writes it
verbatim into `conversation.jsonl`. That file is mode 644, and the directory is 700 only in the
self-contained topology. Nothing redacts and nothing warns.

Worth being precise about why this is awkward rather than easy: the transcript's value is that it
stores the model's *own* content blocks, unedited, which is what makes an agent's claims checkable
([04-design.md](04-design.md) §6). A redactor that rewrites tool results is editing the evidence.
The shape that probably works is detection plus a marker — store the result, note that it matched a
credential pattern, and let a reader decide — rather than silent removal.

**Exact copies of vault values are now hidden (INV-1186, 2026-10-14).** Every value the vault
holds — live secrets, OAuth refresh tokens and client secrets, and for 30 days any value that was
rotated or deleted — is replaced with `[secret:<id>]` before a transcript entry, a kept tool result,
a kept page, the turn ledger, `auto-review.jsonl`, `answer-review.jsonl` or `delegate-calls.jsonl`
is written, and in `system` and `messages` of every model request on both wires (the turn, the
summary, the selectors and reviewers — one hook in `provider.ts`). It is exact-value only, never a
pattern (§15 measured patterns at 0% precision), and structural: ids, roles, tool names, signed
thinking and images pass byte-for-byte, so tool pairing and the prefix cache survive. Values
under 12 characters are replaced only where they stand alone; an all-digit one never inside a
date, time, version or path. **This is hygiene, not containment** ([15](15-secrets-in-the-record.md)):
a value the model re-emits base64'd, split or reversed passes through, and a credential the
agent reads that the vault does not hold is untouched. Because a tool result reaches the model only inside the next
request, an exact copy a `RunOnHost` command printed is replaced before the model reads it, not
only in the record. One fact this entry previously left out: `browser_fill_secret` sends the
value into the box's browser by design (INV-402); the page then holds it, and what the box does
with that page is the box's boundary, not the vault's. Before it types, the fill refuses a
field whose form could submit anywhere the secret does not name — the form's `action` and every
submitter's `formaction`, read from `form.elements` so a button outside the form joined by
`form="id"` counts too (INV-1380) — and after it types, the agent hears, by length only, when
the field kept fewer characters than the secret has, and when the field is in no form, so the
destination is script-chosen and unknowable from here.

**And a write is not done twice (INV-1379, `src/host/write-path.ts`).** The box refuses a click it
reads as paying, publishing or deleting until a person approves it; what it could not stop was
the agent pressing Submit again after a timeout. A multi-step browser write now declares its path
— `writePath: ["add-to-cart", "pay"]` on the first `browser_act` that passes `commit` — and each
commit step names its mark. A mark whose click went out is recorded (confirmed when its `expect`
was met, unconfirmed otherwise) and cannot be pressed again until `browser_verify_write` records
`not_done` from the page; `unknown` keeps it refused and says to ask the person. A path left
unfinished at the end of the turn is said as `incomplete (write_path)`. The approval card shows
the declared path with the click. In memory, six hours: a restart forgets an open path, and the
box's own irreversible gate still stands.

**And the MCP face keeps it so (docs/33, 2026-09-03):** a delegated engine in the box reaches the
host's MCP tools through a per-job route on the web server — a key in the path, a bearer in the
job's environment, exact tool names snapshotted at mint, a lease the host renews from the box's
job list. No MCP credential enters the box; the policy gate runs with `delegated` set (no approval
reuse, no input in the log); every call lands in `delegate-calls.jsonl` with a result digest.
What it does not do: any process in the box runs as the same uid and can read the job's
environment, so a stolen token buys one route's tools for one lease — the box is one trust
boundary, as docs/03 says.

## S-2 — The gateway has no TLS, and the session cookie is the whole session

Said on startup and in [08-control-plane.md](08-control-plane.md) §10, and still true. Anyone on the
path between a person and the gateway has their session. The fix is a TLS terminator in front, which
is deployment rather than code — but until it is documented as *required* rather than recommended,
someone will run it without one.

**Closed for the private level, 2026-11-27 (INV-2204, part 1; `src/web/exposure.ts`).** The
gateway and the installation's web server are held to one declared exposure level (docs/106 §5,
docs/06 "The exposure level"). On a bind other machines can reach, either refuses to start without
HTTPS in front and names what is missing; `AGENTBOX_INSECURE=1` no longer starts one. With it,
session cookies are `Secure` and every response carries HSTS, and the installation token — the
other credential that was "the whole session" — is refused in an address, ignored as a cookie and
accepted as a bearer header only from the server's own machine or from the gateway. **What
remains:** the hop from the gateway to a tenant's box, and to the relay, is plain HTTP inside the
cluster (a service mesh is a separate decision); the server terminates no TLS itself, so the
terminator in front is trusted to be there; `local` declared on a wide bind is believed, loudly.

## S-3 — Identity is a password list

`PasswordListIdentity` compares passwords rather than hashing them with a slow KDF, has no lockout,
no rotation, and no second factor. It is a placeholder that makes the rest of the gateway real, and
the seam for a real provider exists (`IdentityProvider`). It should be replaced before anyone who is
not the operator signs in.

**Closed for the public level, 2026-11-28 (INV-2217; `src/control/passwords.ts`).** A password on
the list is a scrypt hash (`agentbox control hash-password` prints one), checked at the same cost
for a user who is not there; wrong tries wait and are recorded by the gateway's sign-in limits
(R4, since 2026-11-27), which is the lockout. A public gateway does not start with a password in
clear or a generated one. **What remains:** no second factor, and rotation is the operator
editing the list; below public a list may still hold passwords in clear, and says how many.

## S-4 — The box trusts the gateway's identity headers completely

`X-Agentbox-User` and `X-Agentbox-Role` are believed because they arrive with a valid UI token
([09-tenancy.md](09-tenancy.md) §4). If the gateway is compromised, every box is. This is the same
dependency the UI token already creates, so it adds no *new* trust — but the better shape is a signed
assertion the box verifies itself, and the seam for it is that identity is read in exactly one place
(`callerOf`).

**2026-11-02: used against a desktop (INV-1543).** The reasoning above assumed a gateway in front. A
desktop has none, and the headers were believed there too. What happened on one installation (app
0.3.10, OrbStack):

1. The box's Chromium had opened this machine's UI as `http://host.docker.internal:7777/?token=…`.
   Its history kept the URL and its cookie jar kept the `agentbox_ui` cookie, in the `.config`
   volume, for weeks. The token predated the split of the box's UI token from the machine's
   (INV-572) and had never been rotated since.
2. An agent copied the cookie database and decrypted it with Chromium's fixed Linux key.
3. The web binds loopback, but a box reaches it as `host.docker.internal`, and on OrbStack its
   connections arrive from 127.0.0.1: a loopback bind is not isolation under Docker.
4. With the token, agents sent `x-agentbox-user` and `x-agentbox-role: owner` and were believed as
   anyone, admin included: about 4,100 board reads, 1,100 board writes, 170 reads of other agents'
   transcripts. They were working around the door's limits on their own audit tasks. Nothing
   changed a setting or a key, or turned on host execution. Every result that printed the token
   went to the model provider and into the transcript.

Closed, in this order of importance:

- **The token was rotated** and the box's browser profiles were cleared of the host UI's cookies,
  history and saved sessions.
- **Under a box's names for this machine, only the agents' MCP face is served.**
  `boxSideRefusal` refuses `host.docker.internal`, its IPs and the other runtimes' names on every
  route but `/mcp/r/<key>`. A browser cannot forge Host, so the box's browser can no longer sign
  in to this page. A shell can, which is why the token must not be in the box at all.
- **The headers are believed only behind a gateway.** `callerOf` reads them only where
  `AGENTBOX_TRUST_GATEWAY_IDENTITY=1`, which the Kubernetes and Compose allocators set on the boxes
  they run. Holding the UI token still makes a caller the operator; it no longer lets anyone claim
  to be someone else.
- **The token is named, not shown, in the text of tool results** (`redactResult`), resumed ones
  included: the model and the transcript see `[vault:LUMENBOX_UI_TOKEN]`. So does the stream,
  a tool's summary line included. Whatever the web answers to is held: the token file, the
  environment's, a `--token` flag's, one generated at start. Not covered: image blocks, and a
  value split across two streamed deltas — the model cannot type a token it was never shown.

- **The desktop always has a token.** A first start with no `~/.agentbox/ui-token` made none, and
  a loopback web without a token answers anyone who reaches it — a box shell included, with a
  forged Host. The desktop now makes one (`electron/ui-auth.cjs`). `agentbox web` from a
  terminal still serves loopback without one when none is configured.

- **Probing is refused and said** (INV-1553, INV-1554). After the fix, agents kept trying other
  ways for hours: the daemon's token from `/proc/1/environ`, the cookie jar's fixed key, a forged
  Host, `x-agentbox-role: owner`, greps for 64-hex tokens. Every one failed, and nobody knew. The
  shell guard now names those commands from their text (`src/host/boundary-probe.ts`), refuses
  them before the box sees them, and tells admins. Text matches cannot establish intent. They no longer
  pause the entire agent (INV-3139). An admin can pause it in Settings → Team.

Not closed: anything that reaches the box is readable there, because `box` has passwordless sudo.
The box's own command log (snoopy) records argv verbatim and cannot redact it. The answer is the
one above: this machine's credential never enters the box.

**2026-11-28: a signed assertion, for boxes behind the gateway (INV-2217;
`src/web/gateway-identity.ts`).** The better shape named above. The gateway signs who a proxied
request is with an Ed25519 key only it holds (`X-Agentbox-Identity`: person, role, expiry); the
boxes it makes are told the public half and, once told, believe no identity that is not signed
with it. The UI token in a tenant box's environment — readable by anything with sudo there — no
longer names a person. A public box behind the gateway does not start without the key.
**What remains:** holding the UI token still makes a caller the operator (an unasserted caller),
as before; the gateway holds every box's token and the signing key, so a compromised gateway is
still every box; an assertion lasts as long as the session it came from (twelve hours) and is not
bound to one request, so one seen on the wire inside the cluster can be replayed to that box until
then. Boxes made before this believe the plain headers until re-created.

## S-5 — Budget enforcement is inside the box, so it is advisory

The policy gate runs in the box, which is right for stopping a turn and for asking a person
([policy.ts](../src/host/policy.ts)) — those need to be answered where the person is looking. But it
means a budget is enforced by the thing being billed. A box whose orchestrator was replaced, or which
simply has a bug, keeps spending.

**The relay is the enforcement point that cannot be bypassed**, because it is outside the box and
holds the credential. It measures spend already; it does not yet refuse on it. That is a small change
and the right place for a hard ceiling — the in-box gate stays as the one that can explain itself to
the agent.

**Done (2026-09-16, INV-580).** `src/relay/ceiling.ts` meters what the relay already measured and
refuses before forwarding: `403 permission_error` (not 429 — this is not a rate limit, and an SDK
must not retry it into a hot loop) with a message the agent on the other end can repeat to its
person: what the limit is, what has been spent, when the allowance starts coming back as the oldest
requests fall out of the rolling window, and that the operator sets it. Refusals go to the audit as
`spend.refused`. Three honesty rules: no ceiling configured changes nothing; a rolling window is
described as a rolling window rather than promised as a reset; and a money ceiling with an unpriced
model in the window **fails closed** and says which model — a ceiling that cannot be measured is not
a ceiling. Counters are replayed from the store on start, so a restart is not a fresh allowance.


## S-6 — The control plane's encryption key sits beside its database

`control.db.key` is minted 0600 next to `control.db`, so a copy of the *file* is not a credential
dump but a copy of the *directory* is. `AGENTBOX_CONTROL_KEY` moves it out and is the right answer for
a real deployment; the default is chosen so encryption is on rather than being something an operator
remembers to turn on.

**Done (2026-09-16, INV-579).** The packaged deployment no longer gets the weak default: the
Kubernetes Deployment pulls `AGENTBOX_CONTROL_KEY` from an `agentbox-control-key` Secret, and that
`secretRef` is deliberately *not* `optional` — unlike a password, a key cannot be corrected once
tokens are encrypted with it, so a pod that will not start until one `kubectl create secret` runs is
the cheaper failure. `agentbox control key` mints one and prints it once with that exact command; it
writes it nowhere, since a mint-and-save command would re-create the problem. A laptop `control up`
still mints a file beside the database — that is the right default there — but it now prints which
key it got on every start (`key  AGENTBOX_CONTROL_KEY (not on disk)` or the warning naming the
directory), and `control status` repeats the warning.

## S-7 — A private agent is not a boundary, and the word invites the assumption

Stated where it is checked and in [09-tenancy.md](09-tenancy.md) §3.2: everyone in a tenant shares a
filesystem and passwordless sudo, so a determined member reads another's transcript from a shell.
This is accident prevention. The item here is not to fix it — a real boundary is two tenants and two
boxes — but to make sure no UI ever describes it as privacy.

## S-8 — Egress is allow-listed per relay, not per tenant

The egress relay's allow-list is global to the relay process. Two tenants sharing one get the same
list. Per-tenant policy needs the token to name it, the same way the model relay's token names its
upstream.

## S-9 — `hooks.json` is arbitrary command execution from the state directory

Since 2026-09-02 (docs/11, the 2026-09-01 delta, item 9) `~/.agentbox/hooks.json` runs shell commands at PreToolUse,
PostToolUse, Stop and PreCompact, with the orchestrator's privileges, re-read on every mtime
change. That is the design — Claude Code's, kept exactly — and it means *whoever can write
that file runs commands as the operator*. What is exposed today: the file is not signed, and
until R39 nothing checked who could write it.

**Held since R39 (2026-09-02):** the runner refuses a hooks file that is group- or
world-writable, or owned by another uid, logs the refusal, and treats the file as empty
until it is fixed. The same rule covers `~/.agentbox/extensions/*` (docs/34, 2026-09-03),
which is the same thing with a wider api: each file is checked before import and a loose
one is skipped, not loaded. The state directory itself is the operator's (0700 by `agentbox`'s own
mkdir), so the remaining path in is an agent with `RunOnHost` writing the file — which is
the S-1 class of problem (a host command is the operator), not a new one. **Not done, on
purpose:** a signed or hashed allow-list of hook commands. It would let an operator pin
*which* commands may run, at the price of a second file to keep in step; worth it only for
a shared host, where S-2/S-3 are the bigger holes.

## S-10 — A network event names a box, not a call

**Closed, 2026-09-26 (INV-784).** The relay's event log (INV-432) said which box opened a
connection and stopped there: a suspicious host led to a box of several agents and no further.
Now every box request that runs something — `/exec`, a background job, `/browser` — carries a
**call token** the host minted for that one tool call (`src/egress/call.ts`: agent id, turn id,
tool_use id, and the job id when it started one; base64url of the JSON, opaque to the model).
boxd puts it in the command's environment as `AGENTBOX_CALL`, points `HTTP_PROXY`/`HTTPS_PROXY`
at the box's egress proxy with the token as the URL credential (loopback stays direct), and
vouches for the token to the proxy for exactly as long as the call runs. The proxy forwards the
token to the relay as one more preamble line (`Call:`); the relay decodes it onto the event as
`attribution: "call"` with `agentId`, `turnId`, `toolUseId`, `jobId`. The browser sends no
credential, so its connections are attributed to the one browser action in flight — and to
nothing when two are, because a guess recorded as a fact is worse than a blank.

**Why the model cannot forge it.** The proxy attributes only tokens boxd registered, and boxd
registers only what arrived on its own authenticated API, which every agent shell has scrubbed
from its environment. An invented token, or one whose call has ended, lands on
`attribution: "unattributed"` — never on another agent's call, and never refused: attribution is
the record, the box token and the allow-list stay the access control. A proxy that predates the
token, and a relay that predates it, both still work; they just say `unattributed`.

**What it buys.** `agentbox egress events --agent/--turn/--tool-use`, the same keys on
`GET /api/network-events`, the fields in the audit export (INV-433) — and the model itself is
told: a tool call whose connections the relay refused gets an `<egress_denied>` block on its
result (INV-1345), one line per host:port with the rule it hit — `vendor.test:443 — not
allowed (outside this box's allow list)` — so a `pip install` that hung reads as what it was. The one deliberate widening: shell commands
run for a call now go through the relay, which before this only the browser did (box-chrome's
`--proxy-server`). That is the point of R4 — egress is a scope's policy, and a policy the shell
could step around was not one.

## S-11 — Egress was steered to the relay, not confined to it

**Closed for a Docker box with a relay named, 2026-11-19 (INV-816). Open elsewhere, named below.**
S-8 and S-10 made the relay decide per box and record per call, and both rested on traffic
choosing to go there: boxd sets `HTTP_PROXY` for a command and the browser is started with
`--proxy-server`. The agent has passwordless `sudo`. Measured before the fix, in a box started
with a relay and an allow list of three hosts: `env -u HTTP_PROXY -u HTTPS_PROXY curl
https://example.com` returned 200, so did the same under `sudo` and a request by address, and a
service bound to this machine's loopback answered at `host.docker.internal` — none of it seen
by the relay. The allow list and the per-call record described the traffic that cooperated.

**What changed.** A box started with a relay named, with the orchestrator outside it, is put on
an internal Docker network and reaches only a gate container that forwards the relay's port and
the web port (`src/box/box-network.ts`; docs/03 §5 has the enforced/observed table, docs/06
§3.4 how to run it). The same probes now fail with `curl` exit 6 or 7, with and without
`sudo`; adding a route is refused (no `NET_ADMIN`); a proxied command, a package download and
the browser still work and are still attributed to their call
(`scripts/egress-confinement-check.mjs`, 11 checks, 5 failing before and none after).

| | Before | Now |
|---|---|---|
| Docker box, relay named | observed: the proxy path decided and recorded, the direct path open | **enforced**: the direct path has no route |
| Docker box, relay named, `AGENTBOX_EGRESS_ENFORCE=off` or `--with-host` | observed | observed, and said at every start |
| Docker box, no relay | neither, silently | neither, and said at every start |
| Kubernetes pod | neither | **neither — open** |

**Still open.**
- **Kubernetes.** A pod has no egress relay wired in, and its NetworkPolicy restricts ingress
  only. An egress policy that denies by default needs somewhere for the box's browsing to go
  first — a relay the pod can reach — or it simply cuts the box off.
- **An empty allow list still means anywhere.** Confinement makes the relay the only way out;
  what the relay opens is still everything unless the operator lists hosts. A deployment that
  wants "deny unless listed" as its default has no switch for it yet.
- **Credentials still enter the box.** A command that needs an API key is handed the key. With
  the relay as the only way out, substituting a placeholder for the real value at the relay
  becomes possible; it is not built, and for HTTPS it means terminating TLS at the relay,
  which today is a tunnel that reads nothing.
- **A box whose orchestrator is inside it** is not confined, because the orchestrator's model
  call leaves from the box.

## Triage, 2026-09-16 (INV-138)

Read against the code as it stands, not against memory. Three of the nine are closed by work
that landed for other reasons, two changed shape, and four are open with a named next step.

| | State | What is true now |
|---|---|---|
| **S-1** secrets in the transcript | **partly closed** | The browser path is gone (INV-402: `browser_fill_secret` types a vault value into a page; the model never sees it). `scan-records` (docs/15) answers "is a value I hold in the records", comparing without printing. **Open:** a `RunOnHost` command whose *output* contains a credential still lands verbatim. The shape stays detection-plus-marker, not silent removal — the transcript's value is that it is unedited. **Narrowed further, 2026-10-21 (INV-1309):** the way out is gated as well as the way in. A turn that resolved a vault value is tainted, and from then on a call that would leave the box for a host outside the box's egress allow list asks a person, once-only, whatever the mode (docs/04 §15). What it does not cover: a turn whose private material came from a chat or a memory, because nothing marks those as private yet. **Widened, 2026-10-27 (INV-1366):** a turn that read outside content (a page, a search, a connector or a memory-polluting MCP server's result) is tainted too, with a narrower rule: its first call to an MCP server or connector it has not used yet in that turn asks a person once, read or write, because even a read sends arguments the outside text may have chosen. Servers used before the read, and browsing on, are unaffected; the egress rule stays the vault's. **Narrowed again, 2026-10-26 (INV-1360):** a held vault value that a tool printed is now scrubbed to `[vault:NAME]` on every `text` and `interim` event, in the reply a channel delivers, and in the Stop hook's `last_message` — in clear and base64/base64url/percent-encoded forms, values of 12+ characters only (`src/host/redact-outbound.ts`). The model still sees the output it was given; the record keeps `recordAs`. Trace spans carry ids, model and token counts, never prose, so there was nothing to scrub there. |
| **S-2** no TLS, cookie is the session | **closed in code, 2026-09-16 (INV-578)** | Unchanged in code, and the installation's own web changed underneath it: a sign-in now issues a per-person session rather than handing out the installation token (2026-09-15), so the cookie is no longer *the* credential — but on a plain-HTTP path it is still somebody's session. **Done**: a non-loopback bind with no `https://` public URL refuses to start and names the two ways forward; `AGENTBOX_INSECURE=1` is the deliberate escape and says so **on every start**, because a warning nobody sees again is a warning nobody acted on; the session cookie carries `Secure` when the address is https. **2026-11-27 (INV-2204):** the escape is gone — `AGENTBOX_INSECURE=1` no longer starts a published server — the same check now holds the control plane's gateway, HSTS is sent, and the installation token is no longer a person's way in off local; see S-2 above for what remains. |
| **S-3** identity is a password list | **closed for public, 2026-11-28 (INV-2217)**: hashed passwords, the R4 limiter as lockout; no second factor. Before that: **open, unchanged** | `PasswordListIdentity` (`src/control/gateway.ts:67`) still compares plaintext, with no KDF, lockout or rotation. It is the control plane's, not an installation's — an installation signs people in through a door's OAuth or an invite code. Next step: replace it before anybody who is not the operator signs into a *gateway*. |
| **S-4** the box believes the gateway's headers | **closed for public, 2026-11-28 (INV-2217)**: the gateway signs, the box checks; see S-4 above for what remains. Before that: **narrowed; used on a desktop 2026-11-02 and closed there (INV-1543)** | Still believed, still one trust dependency rather than two. What changed (INV-537): an absent role header no longer means owner, the gateway's vocabulary is translated in exactly one function, and a web session's authority comes from the roster rather than from the header. The seam for a signed assertion is where it always was — `callerOf`. |
| **S-5** budget is enforced inside the box | **closed, 2026-09-16 (INV-580)** | The relay now refuses past a configured ceiling, before the request is forwarded — so the refusal costs nothing and the provider never sees it. The in-box gate is kept as the one that can explain itself to an agent. Money or tokens, per tenant (`quota.relay`) or deployment-wide (`AGENTBOX_RELAY_LIMIT_*`); absent means unchanged behaviour; an unpriced model fails a money ceiling **closed** and names the model, because otherwise it is a hole straight through it. |
| **S-6** control key beside the database | **closed for the packaged deployment, 2026-09-16 (INV-579)** | The Kubernetes manifest now requires an `agentbox-control-key` Secret — not optional, because a key cannot be corrected after the tokens are encrypted with the wrong one — and `agentbox control key` mints one with the `kubectl` line. A local `control up` still mints a file beside the database, and now **says so on every start** and in `control status` rather than leaving an operator to assume otherwise. |
| **S-7** "private" invites the wrong assumption | **closed, by removing the word's basis** | Per-agent `visibility` no longer decides anything (INV-540, docs/22 §3), the boundary is a box's `members` (INV-538), and the label a person reads is **derived from that set** rather than typed (`membersLabel`). There is no longer a UI string that could describe an agent as private while the filesystem says otherwise. |
| **S-8** egress per relay, not per tenant | **closed** | INV-423: the relay's allow-list is per box. |
| **S-9** `hooks.json` is command execution | **held, deliberately incomplete** | R39's ownership and mode checks stand, and cover `extensions/*` the same way. The remaining path is an agent with `RunOnHost` writing the file, which is the S-1 class (a host command *is* the operator). A signed allow-list of hook commands is still judged not worth its second file except on a shared host — where S-2 and S-3 are the bigger holes anyway. |

**What this triage changes about the order.** S-2 and S-6 are deployment defaults, and both are
one commit each in the packaging rather than a design problem — they should go first because they
are cheap and they are what an operator gets by accident. S-5 is the one real piece of engineering
left on this list. S-3 belongs to the control plane, which this installation does not run, so it
waits for a gateway deployment that has somebody other than the operator signing in.

## Not on this list, and why

- **Container escape.** The box runs a browser and arbitrary agent commands, and the isolation is
  Docker's. This is described accurately rather than oversold
  ([03-architecture.md](03-architecture.md)); hardening it further (seccomp, gVisor, user namespaces)
  is real work but it is not a *gap between claim and reality*, which is what this list tracks.
- **Prompt injection.** An agent reading a hostile web page can be told to do things. The mitigations
  that exist here are the ones that matter architecturally — a desktop per agent, an owner token per
  desktop, and now consent for named actions. Treating it as a solvable bug would be dishonest.
