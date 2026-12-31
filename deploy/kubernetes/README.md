# LumenBox on Kubernetes

For a new single-organisation installation with PostgreSQL, see the [staged enterprise template](enterprise/README.md). It renders private access first and provides an optional Pilot edge.

The control plane runs in the cluster and gives each tenant a box that is itself a pod. Per
tenant: one Pod, one ClusterIP Service (`boxdUrl` is `http://<pod>.<ns>.svc:1337` and never
drifts), three PVCs (work / config / hostd, the same three volumes Docker gives a box), and one
Secret holding the box's tokens — credentials travel by `envFrom` reference, never as plaintext in
the Pod spec.

For a standalone organization server running `lumenbox web` instead of this control-plane
gateway, use `organisation.yaml`: it mounts the `agentbox-organisation-state` PVC at the
directory named in `AGENTBOX_HOME` (`/state`). The generated installation token is stored in
`$AGENTBOX_HOME/ui-token`, not printed in the pod logs; it is the CLI's credential inside the pod
and signs nobody in from a browser (see [TLS](#tls-and-the-exposure-level)). Browser sessions are signed with a key
derived from it. Keep that volume across rollouts so browser sessions keep working. Without the
volume, every restart creates a new token and signs out the whole organization. If you supply
`AGENTBOX_UI_TOKEN` yourself, reference a stable Kubernetes Secret.

That volume holds every person's conversations, messages and audit ledgers, and most of it only
grows. `organisation.yaml` asks for `20Gi`; size it by head count with the estimate in
[docs/108 §2.4](../../docs/108-resource-requirements.md#24-organisation-server-state-capacity-per-person),
which also says how to grow the claim in place. Admins are told on Settings → Team when it passes
85% full, and in red at 95%.

## Apply order

The manifest pins a published Box image independently of the desktop App version.
Skip the build if your cluster can pull that image. For a private registry or a different tag,
set both the Deployment's `image` and the ConfigMap's `AGENTBOX_IMAGE` in
`control-plane.yaml` to the same pullable image before applying it.

```sh
# 1. Optional: build and push to your registry (replace the example hostname).
image_repo=registry.example.com/lumenbox
image_tag=$(node -p 'require("./package.json").version')
AGENTBOX_IMAGE_REPO="$image_repo" npm run build:image
docker push "$image_repo:$image_tag"
```

```sh
# 2. Namespace, then the identity, then the workload. RBAC references the namespace, and the
#    Deployment references the ServiceAccount, so this order is the one that applies cleanly.
kubectl apply -f deploy/kubernetes/namespace.yaml
kubectl apply -f deploy/kubernetes/rbac.yaml
```

### 3. Create the gateway account

Generate and save a random admin password in your password manager (use letters and digits;
`:` and `,` separate fields in the account list). In a private Bash terminal with shell tracing
off, paste it at the hidden prompt. `kubectl` prints only the Secret creation status, not the
password. Use the saved password to sign in as `admin`.

```bash
read -rsp 'Paste the saved admin password: ' admin_password
printf '\n'
kubectl -n agentbox create secret generic agentbox-control-users \
  --from-literal=AGENTBOX_CONTROL_USERS="admin:${admin_password:?Admin password is required}:default"
unset admin_password
```

```sh
# 4. The key the stored box tokens are encrypted with, kept out of the PVC that holds the
#    database. Without it the control plane mints a key onto /state and a snapshot of that
#    volume carries both halves — so the Deployment requires this Secret rather than starting
#    without it. Mint it before the first start: changing it later makes the tokens already in
#    the store unreadable.
kubectl -n agentbox create secret generic agentbox-control-key \
  --from-literal=AGENTBOX_CONTROL_KEY="$(openssl rand -hex 32)"

# Set the upstream provider key and any image overrides in control-plane.yaml first.
kubectl apply -f deploy/kubernetes/control-plane.yaml
```

If you skipped step 3, the control plane logs a generated admin password on every start
instead — fine for a look around, wrong for anything longer.

## TLS and the exposure level

For the optional [DingTalk browser pilot](PUBLIC-PILOT.md), use its dedicated
Service and policy instead of the general organisation ingress below. Never
publish the internal web port for the pilot.

Neither server terminates TLS, and neither starts on a network without it in front. Each reads
an exposure level at start (`AGENTBOX_EXPOSURE`: `local`, `private`, `public`; docs/06 "The
exposure level") and refuses a configuration weaker than the level requires, saying what is
missing in the pod's log.

**The control plane (`control-plane.yaml`)** ships as `local`: the Service is ClusterIP and the
smoke check below reaches it by `kubectl port-forward`, from your own machine. Before anyone
signs in over a network, put an Ingress that terminates TLS in front of the `agentbox-control`
Service's `gateway` port and set, in the `agentbox-control` ConfigMap, `AGENTBOX_EXPOSURE:
"private"` and `AGENTBOX_PUBLIC_URL: "https://<the Ingress host>"`. The session cookie is then
`Secure` and responses carry HSTS. With `private` and no `https://` address the pod exits with
the reason.

**The organisation server (`organisation.yaml`)** ships as `private`, because members open it
from their own computers: replace `REPLACE_WITH_PUBLIC_HOST` in `AGENTBOX_PUBLIC_URL` with the
host of an Ingress like this one (the class, the certificate and the timeouts are your
cluster's; the desktop stream is a WebSocket, so the Ingress must allow upgrades and long reads):

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: agentbox-organisation
  namespace: agentbox
  annotations:
    nginx.ingress.kubernetes.io/proxy-read-timeout: "3600"
    nginx.ingress.kubernetes.io/proxy-send-timeout: "3600"
spec:
  ingressClassName: nginx
  tls:
    - hosts: [lumenbox.example.com]
      secretName: lumenbox-example-com-tls
  rules:
    - host: lumenbox.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: agentbox-organisation
                port:
                  name: web
```

At this level the installation token is not a way in. `?token=` in an address is refused and
the token is accepted only as `Authorization: Bearer` from inside the pod. The first Admin opens
`https://<host>/bootstrap`; everyone else signs in as themselves.

After setup, members open `/` to sign in. For recovery on an installation explicitly
configured with `AGENTBOX_EXPOSURE=local`, an operator can open `/operator` over a
loopback-only port forward and enter the installation credential. Keep that forward
bound to `127.0.0.1`. The server cannot tell who can reach the forwarded port.
For shared access use the HTTPS and `private` configuration above, which disables
operator credential sign-in.

### The first Admin

The first Admin signs in at `/bootstrap` with a one-use code the server writes to
`/state/bootstrap-code` (24 hours), through a DingTalk or a Feishu channel. The server sets up
its `dingtalk` and `feishu` channels by itself; what they need is a vendor app, and the app's
credentials come from the environment — the `agentbox-organisation-env` Secret the Deployment
reads, which must exist before the pod starts. Nothing has to be configured in a page first, and
no page asks for the installation token.

| Channel | Variables in `agentbox-organisation-env` | Callback address to register in the vendor's app |
|---|---|---|
| DingTalk | `DINGTALK_CLIENT_ID`, `DINGTALK_CLIENT_SECRET` | `https://<host>/auth/dingtalk/callback` |
| Feishu | `FEISHU_APP_ID`, `FEISHU_APP_SECRET` | `https://<host>/auth/feishu/callback` |

`<host>` is the host in `AGENTBOX_PUBLIC_URL`. Set one app or both. For a DingTalk app, in a
private Bash terminal with shell tracing off, paste the app's Client ID and Client Secret at the
prompts (the secret's prompt is hidden; `kubectl` prints only the Secret creation status):

```bash
read -rp 'DingTalk app Client ID: ' dingtalk_client_id
read -rsp 'DingTalk app Client Secret: ' dingtalk_client_secret
printf '\n'
kubectl -n agentbox create secret generic agentbox-organisation-env \
  --from-literal=DINGTALK_CLIENT_ID="${dingtalk_client_id:?Client ID is required}" \
  --from-literal=DINGTALK_CLIENT_SECRET="${dingtalk_client_secret:?Client Secret is required}"
unset dingtalk_client_id dingtalk_client_secret
```

For a Feishu app the same, with `FEISHU_APP_ID` and `FEISHU_APP_SECRET`. A Secret changed after
the pod started reaches the server at the next start (`kubectl -n agentbox rollout restart
deploy/agentbox-organisation`). Until one app is set, `/bootstrap` says which variables are
missing and which callback address to register; once one is, it shows "Sign in with DingTalk" (or
Feishu): read the code with `kubectl -n agentbox exec deploy/agentbox-organisation -- cat
/state/bootstrap-code`, enter it, and sign in. The other way to configure a channel is from inside the pod: the
settings routes (`/api/channels/records`) still answer a call over loopback with the bearer token
in `/state/ui-token`.

### Organisation sign-in and recovery

Before upgrading, verify that an administrator can sign in through a configured channel.
Organisations moving from a version without the invitation switch start with invitations
off. Pending codes are cancelled. Existing sessions remain valid.

An administrator who signed in recently can enable invitations under Settings → Team →
People. If all administrators are locked out, restore the channel first. For emergency
recovery, an authorised operator inside the pod can use the loopback bearer credential
to POST `{"enabled":true}` to `/api/people/invite-policy`, then POST `{"role":"admin"}`
to `/api/channels/invite`. The response contains a single-use code for the web sign-in
page. It expires after 15 minutes. Keep it out of logs and URLs. Once access is restored,
check the administrator's channel access and POST `{"enabled":false}` to the policy
endpoint to cancel any remaining codes.

The Ingress controller must set `X-Forwarded-For` with the client's address as its last entry
(ingress-nginx and Traefik do): it is how the server tells a member's request from the CLI's, and
the address its sign-in limiter counts. Behind a second proxy (a cloud load balancer, a CDN), let
the controller pass the real client address through (`use-forwarded-headers` and
`proxy-real-ip-cidr` on ingress-nginx), or everyone shares one address and one person's wrong
tries make everyone wait. Members must open the host in `AGENTBOX_PUBLIC_URL`: reached by another
name, the page loads and its changes are refused as cross-origin (docs/06, "Sign-in limits and
what a browser is held to").

Tell the server who its proxy is, and admit only that. Set `AGENTBOX_TRUSTED_PROXIES` in
`agentbox-organisation-env` to the range the Ingress controller's pods get their addresses from
(or the controller's own addresses): the forwarded address is then believed only from there, and
a pod that reaches port 7777 directly is counted as itself. And keep it from reaching the port at
all: The selectors
below are ingress-nginx's defaults; use your controller's namespace and labels:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: agentbox-organisation-ingress
  namespace: agentbox
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: agentbox-organisation
  policyTypes: [Ingress]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: ingress-nginx
          podSelector:
            matchLabels:
              app.kubernetes.io/name: ingress-nginx
      ports:
        - port: web
```

Personal boxes reach the server too (their agents' MCP face and model relay): if the policy above
cuts them off, add a second `from` selecting the box pods. It needs a CNI that enforces
NetworkPolicy.

### What a box may send (INV-2368)

Every box pod gets its own NetworkPolicy (`src/control/kube-box.ts`). Ingress: only pods labelled
`agentbox/role: control`. Egress: DNS on port 53 (kube-dns, or a node-local cache on
169.254.20.10), pods labelled `agentbox/role: control` (the control plane's relay, the organisation
server's MCP face and model relay), and `0.0.0.0/0` / `::/0` **except** `10.0.0.0/8`,
`172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, `169.254.0.0/16`, `fc00::/7` and `fe80::/10`.
So a box reaches the internet and its orchestrator, and not the pod and Service networks, the
nodes, the API server, another tenant, your LAN or the cloud metadata service (which hands the
node's credentials to whoever asks). The box's browser is held to the same inside the box whatever
the CNI does; this policy is what holds every other process in the pod.

- **It needs a CNI that enforces NetworkPolicy, Egress included** (Calico, Cilium, Antrea, a
  cloud's policy add-on). With one that does not (plain flannel, for one), the policy is
  accepted and does nothing; check with `kubectl -n agentbox exec <box> -- curl -m 3
  http://169.254.169.254/` — it must time out.
- **Pod or Service CIDRs outside those ranges** (a cluster numbered from public space) are not
  covered: add them to the excepted list in your own copy of the policy, or block them at the CNI.
- **Intranet sites for the box's browser:** an Admin lists them in Settings → Sandboxes → Private
  sites the browser may open. The organisation server writes the listed addresses and CIDRs into one
  more policy, `agentbox-browser-sites`, over every box pod (each with the metadata, loopback and
  multicast ranges excepted), and removes it when the list has none. A NetworkPolicy knows addresses
  only: **a listed host name also needs its address or CIDR in the list**, or the cluster's network
  blocks it. The policy applies to every process in the box, not only the browser. A control-plane
  tenant's list is not carried into the control plane's policies: allow its sites with a policy of
  your own, as below.
- **A box that must reach something inside** (an internal Git server, a registry mirror): policies
  add up, so allow it with one more policy of your own, by address:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: agentbox-boxes-to-git
  namespace: agentbox
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/managed-by: agentbox
  policyTypes: [Egress]
  egress:
    - to:
        - ipBlock:
            cidr: 10.20.30.40/32
      ports:
        - port: 443
```

If you inspect the deployment from a Mac running the LumenBox desktop app, local port `7777` is
already bound by your personal desktop installation (`127.0.0.1:7777`). Forward a distinct local
port when testing with `kubectl port-forward` — for example `kubectl -n agentbox port-forward
svc/agentbox-organisation 17777:7777` — so you reach the organisation server rather than the local
desktop app.

## How it wires together

- The control plane authenticates to the API server with its own ServiceAccount (mounted token +
  CA); outside a cluster it falls back to `KUBECONFIG` (token or client-cert auth only — exec
  plugins such as gke/eks helpers are refused with instructions).
- Boxes reach the relay and the control plane through the `agentbox-control` Service
  (`http://agentbox-control.agentbox.svc:8788` / `:8080`). Rename that Service and set
  `AGENTBOX_K8S_RELAY_URL` / `AGENTBOX_K8S_CONTROL_URL` to match.
- Per-box resources come from the allocation policy: 4Gi memory and 10Gi per PVC by default,
  tunable with `AGENTBOX_K8S_MEMORY` / `AGENTBOX_K8S_STORAGE`; `AGENTBOX_K8S_STORAGE_CLASS` pins a
  StorageClass when the cluster default is not what boxes should get.
- For an optional namespace quota and how to diagnose a rejected allocation, see
  [Capacity](ONBOARDING.md#6-capacity).

## Smoke check

```sh
kubectl -n agentbox logs deploy/agentbox-control          # banner names allocator "kubernetes"
kubectl -n agentbox port-forward svc/agentbox-control 8080:8080
# sign in at http://127.0.0.1:8080/gateway/login, then:
kubectl -n agentbox get pods,svc,pvc,secrets -l app.kubernetes.io/managed-by=agentbox
```
