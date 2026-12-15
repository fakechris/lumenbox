# LumenBox threat model

## Basis and evidence

This model covers the personal and organisation editions of LumenBox, including the hosted multi-tenant control plane. The [security policy](SECURITY.md) defines the disclosure process and scope. The [system overview](docs/113-system-overview.md), [remote access requirements](docs/106-stable-surface-and-client-api.md), and [security backlog](docs/10-security-backlog.md) describe the architecture, security guarantees, and known limitations. The identity model and access expectations are described in the [domain model](docs/22-domain-model.md), [guest turns](docs/97-guest-turns.md), [organisation onboarding](docs/109-organisation-onboarding.md), and [organisation administration](docs/111-organisation-administration.md).

The checked-in Kubernetes manifests and Docker configuration describe supported deployments. Actual network exposure, CNI enforcement, trusted proxy configuration, and service hosting must be verified for each deployment.

## System overview and trust boundaries

LumenBox is a TypeScript/Node.js agent orchestrator. A server accepts people and external events, sends context to model providers, and controls Linux sandboxes through authenticated boxd HTTP requests. Each sandbox contains agent-controlled shell processes, files, browsers, and separate X11 desktops. Personal installations run under an Owner on their machine. Organisation installations have Admins, members and viewers, box membership, and shared host state. The multi-tenant control plane allocates tenant sandboxes, authenticates users, proxies their requests, and meters provider usage.

Major components use these stable names for findings.

| Component | Code covered and authority |
| --- | --- |
| Web and Client API | `src/web/`, `clients/contract/`. Browser sessions, `/api/v1`, MCP entry points, device pairing, files, and proxied desktops. |
| Host Runtime | `src/host/`, `src/agents/`, `src/channels/`. PolicyGate, turns, tools, jobs, schedules, guest conversations, channel identities, vault, and durable records. |
| Sandbox | `src/box/`, `src/boxd/`, `src/cua/`, `src/protocol/`, `docker/`. Box lifecycle, boxd, shell, filesystem, browser, displays, native execution, and Docker isolation. |
| Control Plane | `src/control/`, `deploy/`. Gateway, tenant membership, allocation, SQLite, Kubernetes objects, RBAC, PVCs, Secrets, and network policy. |
| Phone Relay | `src/mobile-relay/`, host integration `src/web/phone-relay.ts`. WebSocket transport and encrypted phone-to-installation sessions. |
| Push Gateway | `src/push-gateway/`. Device registration, wake dispatch, APNs/FCM credentials and device-token storage. |
| Network Relays | `src/egress/`, `src/relay/`, related `src/host/*egress*` and `model-relay.ts`. Browser/outbound network policy and provider-key-holding model relay. |
| Desktop App | `electron/`. Local application shell, server supervision, organisation connections, and OS-keychain integration. |

The container or pod is the primary sandbox security boundary. `docs/113` §6.1 explicitly gives agents sudo inside it. Separate displays, agent ownership tokens, filtered shell environments, and the `box`/`hostd` user split reduce accidents but provide no isolation from a determined root-capable agent sharing that sandbox. Cross-sandbox, sandbox-to-operator, and cross-tenant access remain security boundaries. The gateway is highly trusted because it holds box credentials and the identity-signing key. Model output, browser pages, repository content, attachments, and outside messages are untrusted inputs even when an agent processes them.

## Attack surface

| Entry point | Authentication and exposure |
| --- | --- |
| Installation web UI, `/api/*`, sign-in/bootstrap, OAuth callbacks | Loopback is the default. Private/public installations require individual sign-in and HTTPS via a declared terminator. `src/web/exposure.ts` validates startup requirements. Personal Owner, organisation roster and gateway sessions have different authority. Bootstrap is a one-use operator-assisted flow. |
| `/api/v1/*`, device pairing and refresh, event streams, downloads and desktop tickets | Bearer device, personal or service credentials, with role, scope and visibility checks in `client-api/frame.ts` and handlers. Sign-in operations are deliberately reachable before authentication. Supported through HTTPS or the encrypted phone connection. |
| MCP `/mcp` and delegated job routes | Person-issued token for the side door. Per-job lease and bearer for delegated routes. PolicyGate still governs tool authority. Public reachability depends on installation exposure. |
| `POST /hooks/<id>` and scheduler | A webhook carries its own bearer secret or signature. `src/host/webhooks.ts` implements constant-time secret comparison, HMAC verification and replay-window helpers. Schedules enter as unattended work under recorded routine authority. |
| DingTalk, Feishu and Telegram adapters | Outbound long connections or polling receive external messages and sender identities. `src/channels/manager.ts` resolves identities and roles. Guest group-chat messages have a restricted guest-turn path, separate from member commands and approvals. |
| boxd `:1337`, shell/files/browser/display routes, VNC/WebSocket upgrades | Host-to-box bearer token, startup refusal for an inadequate daemon token, per-agent display guards where applicable, and operation authority checks. `/health` is intentionally unauthenticated. `docs/106` R7 prohibits Internet publication of boxd. Docker binding, tunnels and Kubernetes ClusterIP/NetworkPolicy determine actual reachability. |
| Control-plane gateway `:8080`, tenant APIs and administration | Configured identity provider/password list, signed sessions, tenant membership and role checks. Gateway strips caller identity headers and sends Ed25519 assertions. Intended network access uses TLS termination. Operator CLI and allocation controllers also hold Kubernetes authority. |
| Model relay `:8788` | Per-box relay token selects the allowed upstream. `src/relay/server.ts` permits `/v1/messages` and `/v1/messages/count_tokens`, enforces configured spend limits, and retains provider credentials outside the tenant sandbox. Health checks are unauthenticated. |
| Egress relay and sandbox browser proxy | Configuration, relay credentials and call identity govern outbound streams. `src/egress/dial.ts` and relay-side address checks judge resolved addresses and dial those addresses. Docker network confinement depends on the deployment mode described below. |
| Phone relay WebSocket server | Publicly reachable transport is a supported deployment. NK pairing and IK reconnect use X25519, ChaCha20-Poly1305 and SHA-256 in `src/mobile-relay/noise.ts`. The installation admits paired devices. Relay routing identifiers alone do not grant installation authority. |
| Push gateway `/v1/devices/register`, `/v1/devices/unregister`, `/v1/push/send` | Internet-facing use is supported. Recipient capability tokens, device identifiers, strict Zod request schemas, body limits and per-IP/per-recipient limits are relevant controls. No account authentication may be assumed beyond what the handler actually enforces. `/health` is public. |
| Local CLI, templates, connectors, backup/export and Electron shell | Normally available to the operator or a local process. These operations can read host state, execute tools or install integrations. Their local precondition must be preserved when assessing reachability. |

## Browser approval boundary

A one-use signature binds the host's approval to a managed browser request and daemon
instance. It does not cover browser input from other software inside the Box. An embedded
orchestrator shares its signing environment with root-capable workloads. In this mode
the signature cannot establish an independent approver against a malicious workload.
Even with an external signer, protecting the managed request does not establish exclusive
access to the browser. For an adversarial boundary, isolate both the protected resource
and the independent approval authority from those workloads. See
[Box authority](docs/130-box-authority.md).

## Data stores and integrations

- Installation `AGENTBOX_HOME` contains roster, box/agent records, conversations, transcripts, memory, knowledge, policy/approval records, audit ledgers, tokens and settings. JSON/JSONL is common. These records hold confidential business material and evidence of authorisation.
- `src/host/vault.ts` stores actual secret values, OAuth refresh tokens and client secrets in a permission-restricted `vault.json` file, mode 0600. Its current protection is filesystem access plus grant enforcement. Listing APIs return metadata. Encryption at rest is not established for this file.
- Control-plane `src/control/store.ts` uses `node:sqlite` for users, tenants, memberships, boxes, credentials, usage and audit. Box/UI/relay tokens are encrypted. A whole-directory backup can include the fallback encryption key. The Kubernetes manifest instead requires a separate control-key Secret.
- Sandbox work/config volumes contain source, deliverables, browser cookies, sign-ins and agent-installed programs. An in-box orchestrator also has a hostd state volume. Anyone deliberately granted root-capable execution in that sandbox can reach its contents.
- Push-device SQLite stores native push tokens and routing metadata. Relay pairing records and installation keys authenticate phones. Native phone clients live in separate repositories.
- Model providers receive turn context and approved tool results. DingTalk, Feishu and Telegram hold application/bot credentials and process messages and files. APNs and FCM receive native push routing and generic wake information. Docker/image registries supply executable sandbox images. Kubernetes API credentials let the allocator create pods, volumes, Services, Secrets and policies.

## Assets and attackers

Assets include operator and provider credentials, browser sessions, customer and company source and conversations, private memory and knowledge, tenant and box isolation, truthful approvals and audit records, integrity of filesystem operations and desktop actions, provider spend, and service availability. The repository establishes confidentiality and authority guarantees. It does not establish a business-specific ordering among those assets.

Relevant attackers include unauthenticated remote callers at exposed routes, malicious pages and message/attachment senders, guest chat participants, invited members or viewers attempting privilege escalation, one tenant attacking another, compromised device/service/relay credentials, and a compromised agent with root inside its assigned container. Operator-only and build-time flaws retain those access preconditions.

Organisation onboarding and roster controls are documented in `docs/109`. Guest participation is deliberately supported under `docs/97`. Public self-registration to full member authority is not established. The personal installation's Owner is a separate trust model from an organisation's Admin. Actual deployed audience and exposure await operator confirmation.

## Existing controls and documented limitations

- `docs/106` §5 requires secure startup by exposure level, individual identities off loopback, sign-in throttling, origin checks, scoped desktop sessions, box-hop verification and token rotation, and auditing. `src/web/exposure.ts`, `browser-guard.ts`, `src/box/box-tls.ts` and `token-rotation.ts` are implementation anchors.
- `src/web/reach.ts` derives visibility from live box membership, including for organisation Admins. `client-api/frame.ts` combines current principal role, credential scopes, operation checks and resource handlers, and rechecks protected replays/streams.
- `src/host/policy.ts` supplies PolicyGate for tools, budgets, stops and approvals. `src/host/guest-turn.ts` is the restricted guest path. External text cannot establish tool authority by itself.
- `src/boxd/fs-service.ts` uses realpath-aware transfer checks. Boxd's token store supports rotation, and display ownership/authority checks reduce unintended cross-agent actions.
- `src/web/markdown.ts` sets markdown-it `html: false`. `browser-guard.ts` adds origin and security headers. Its CSP permits inline scripts and styles and cannot be treated as a complete XSS control.
- `docs/113` §6.2 distinguishes Docker network-enforced egress with an outside orchestrator and relay, observed-only modes, and unrestricted default personal egress. Kubernetes policy blocks inside ranges when the CNI enforces it, while general Internet egress remains available. No claim of a global Kubernetes outbound allowlist is justified.
- `docs/10` records secret-redaction limits. Obfuscated/re-emitted secrets can evade matching. A sandbox grant deliberately lets a sandbox process read that secret during its authorised command. These are documented limitations. Broader credential theft or unauthorised host access is not thereby accepted.

## Security invariants

These are requirements for code that crosses a trust boundary.

### Authentication and session integrity — CWE-287, CWE-384

Off-loopback exposure satisfies `resolveExposure` and the requirements in `docs/106` §5. Gateway sessions validate their signatures and expiry. `PasswordListIdentity` uses `src/control/passwords.ts` slow hashes where required. OAuth state and device PKCE remain bound to the initiated flow, and rotating refresh credentials remain tied to their family. `src/web/gateway-identity.ts` verifies signed assertions before treating headers as a person. Plain caller-supplied identity or role headers never establish that person. Box daemon routes require the box credential, apart from deliberately minimal health responses. Neither health nor a relay routing identifier grants execution authority.

### Authorisation, tenant isolation and approvals — CWE-862, CWE-639, CWE-441

The gateway and control store bind each operation to the authenticated user's tenant membership. `reachOf`, `mayEnterBox`, credential scopes and API resource checks constrain every read, write, stream, ticket and replay to current authority. Organisation Admin status alone does not confer every member's sandbox contents. `PolicyGate` checks the actual tool operation, principal, budget and required approval. Guest text cannot acquire member tools or answer approvals. Box identity, tenant identity and desktop ownership travel with execution and cannot be selected solely by a request's arbitrary identifier. A revoked credential or stopped turn cannot continue through an old stream or queued operation.

### Injection and external execution — CWE-89, CWE-78

Control-plane SQLite operations bind untrusted values through prepared statements. Dynamic SQL fragments are selected from trusted code. Intentionally executing an approved agent shell command stays within its authorised box or explicitly authorised host tool. Structured lifecycle, Kubernetes, file and outbox operations preserve argument boundaries and validate names before building commands. Interpolating a channel filename, tenant identifier, URL or attachment field into an operator shell creates authority the sender was never granted. Model output and webhook bodies remain data until the same policy-controlled execution path authorises an operation.

### SSRF, egress and relay authority — CWE-918

`src/egress/address.ts`, `hard-deny.ts`, `dial.ts`, `relay.ts` and browser-site policy evaluate the actual resolved destination and connect to the approved address. Redirects, WebSockets, IPv6 and private/metadata addresses retain equivalent checks. Browser private-site exceptions are operator-controlled. `src/box/box-network.ts` enforces Docker egress only in modes where network topology prevents bypass. `KubeBoxes` creates the appropriate ingress/egress policy and Secrets without handing tenants Kubernetes authority. The model relay selects its upstream from the authenticated token and permits only its fixed API paths. A caller-controlled upstream address or forwarded operator credential violates that boundary.

### Browser output and cross-origin requests — CWE-79, CWE-352

Model, channel and repository text use markdown-it with `MARKDOWN_OPTIONS.html` false or context-appropriate escaping. Generated UI components keep untrusted strings out of executable HTML and script contexts. Custom renderers and direct innerHTML/template interpolation require their own safe construction. `originRefusal` guards cookie-bearing state changes and socket upgrades, and OAuth callbacks retain state binding. CSP's `unsafe-inline` is a documented gap, so escaping and safe DOM construction remain essential.

### Files, imports and native host access — CWE-22, CWE-59, CWE-367

`requireDownloadable`, `uploadTarget` and the chunked upload path use the same allowed roots, canonical paths and symlink constraints. File operations retain those constraints through the actual open/write, including concurrent replacement. `safeFileName` prevents a chat attachment name from becoming a path. Native/headless execution uses declared roots and OS confinement through `src/boxd/confinement.ts` and `headless.ts`. A lexical prefix check alone cannot authorise filesystem access. Box-root privileges do not authorise crossing into the operator filesystem or another tenant volume.

### Secrets and cryptography — CWE-200, CWE-295, CWE-326

`Vault` checks holder, expiry, use and domain grants for every resolution, records use, and keeps values out of ordinary APIs and prompts. Sandbox access requires the explicit sandbox grant. `src/box/secret-env.ts` filters unnecessary inherited credentials. Control-store encryption keys remain separate from copied databases where configured, and key material stays out of logs and manifests. Box TLS verifies or pins its peer. Gateway assertions verify Ed25519 signatures and expiry. Phone NK/IK handshakes reject invalid/low-order points, authenticate the paired peer, enforce nonce bounds and verify ChaCha20-Poly1305 tags. Pairing identifiers do not replace cryptographic authentication. Secret matching is hygiene and cannot prove a transcript free of transformed secrets.

### Webhooks, push and bounded resource use — CWE-294, CWE-400

Webhook routes authenticate with the configured secret or HMAC and apply the replay policy and body bounds appropriate to that mode. Routine payloads cannot expand the routine's authority. The push gateway's strict schemas accept only wake metadata and reject business text. Registration, unregister and send handlers enforce the capability or ownership checks their operation requires, with rate limits supplementing those checks. Relay frames, shell/file results, body sizes, allocation quotas and provider spending remain bounded across concurrent requests and retries. An idempotent retry preserves original authorisation and avoids duplicate effects.

## Accepted boundaries and open questions

Agents can run as root inside their assigned sandbox. Outbound network enforcement depends on the deployment mode above. Tenant separation, the operator filesystem, credential confidentiality, and private-network policy remain security boundaries. The security backlog records known limitations and deferred work.

Deployment-specific risk decisions depend on which modes are in use, which documented entry points are exposed, and which assets the operator considers most sensitive. Assess findings against their stated access requirements and confirmed deployment facts.
