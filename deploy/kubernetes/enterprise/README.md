# Enterprise deployment kit

Use this for a **new** single-organisation installation. It reuses the namespace, RBAC,
PVC, Service and Server in the parent directory. It does not export a cluster, install
a certificate, change DNS, create credentials or deploy on render. Keep site files
and rendered output outside the checkout. The example uses documentation addresses.

| Source | Destination | Purpose |
|---|---|---|
| Browser or native app | TLS edge on 443 | One HTTPS origin, including DingTalk callbacks |
| Dedicated Nginx edge | organisation-pilot:7780 | Optional restricted listener in the same Server pod |
| Personal Box | agentbox-organisation:7777 | Private MCP and host traffic |
| Kubelet | Server 7777 /readyz | Readiness only |
| Server | Box ClusterIP on 1337 | Box daemon, created on demand with per-Box storage |
| Setup Job and Server | PostgreSQL on its private endpoint (normally 5432) | Organisation records |
| Setup Job and Server | Same 20 GiB RWO claim, home /state/home | Installation and file state |

No NodePort, external database port, static Box or second Server is required. Pilot is
optional. Private mode does not run the listener. The example uses one replica with
Recreate. Updates can interrupt service. Do not scale writers against the same home.

## Render without contacting a cluster

From this directory with Node 22 and kubectl with Kustomize v5, run the following
in a private shell. Use a new output directory per installation.

```sh
umask 077
out=$(mktemp -d)
cp example.json "$out/site.json"
# Edit the copy before real use. Never put credentials in this file.
node render.mjs setup "$out/site.json" > "$out/setup.yaml"
node render.mjs private "$out/site.json" > "$out/private.yaml"
node render.mjs pilot "$out/site.json" > "$out/pilot.yaml"
node render.mjs nginx "$out/site.json" > "$out/site.conf"
```

- **release** pins the Server, setup image and default image for newly created Boxes
  together. Choose an approved published tag. Existing Boxes have their own upgrade.
- **host** is a dedicated DNS name without a scheme, path or port. Register
  `https://<host>/auth/dingtalk/callback`. Verify both DNS and certificate ownership.
- **proxyPeer** is the single IPv4 address the Server actually observes for its
  trusted TLS proxy. **pilotUpstream** is the DNS name or ClusterIP Nginx can reach.
  An edge outside cluster DNS needs a private route and a resolvable address.
  Do not trust a shared NAT, arbitrary pod subnet or the client's address as the peer.
- **clients** is a comma-separated IPv4 allowlist. Only select `any` deliberately.
  For a controller inside Kubernetes, adapt the policy to namespace and pod selectors
  as shown in [PUBLIC-PILOT](../PUBLIC-PILOT.md). Check CNI enforcement, node traffic,
  source translation and other additive policies before exposure.
- Optional Box defaults such as AGENTBOX_K8S_STORAGE and AGENTBOX_K8S_IMAGE_PULL_POLICY
  belong in the operator-managed environment. Use the cluster's StorageClass and
  validate its capacity separately. The [quota example](../quota.yaml) is opt-in.
  Branding and site-specific model or network settings are omitted.

## Optional database in Kubernetes

Skip [postgres.yaml](postgres.yaml) for an existing database provider. Otherwise
create the enterprise-db namespace and supply the postgres-admin Secret there
with a password key. Review the image pin, PVC size, resource limits, encrypted
storage, transport encryption and recovery plan before applying postgres.yaml.
The example is single-instance and does not configure database TLS or automatic
failover. The governing headless service gives the StatefulSet stable identity.
Use organisation-db.enterprise-db.svc on 5432 as the private client endpoint.
Ingress admits the setup and Server pods by namespace and label. Verify the CNI
enforces it and restrict who can create workloads in those namespaces. Egress is
denied by default. Add specific backup destinations only if needed.

Wait for readiness, then have the database administrator provision a separate
non-superuser login owning an empty application database. Supply its URI to
the Server namespace through the operator's secret manager. Do not reuse the
bootstrap password. Changing the bootstrap Secret after initialisation does
not rotate a running database's credentials.

## First installation

1. Use a dedicated cluster namespace with private network access. Review the RBAC
   in [rbac.yaml](../rbac.yaml). Create the namespace from [namespace.yaml](../namespace.yaml).
   Provision a private, empty PostgreSQL database, a dedicated schema owner,
   persistent storage and tested backups separately. A private StatefulSet with
   a ClusterIP or a managed database can supply the same interface.
2. Provision two Secrets in agentbox through your secret manager. The Secret
   `organisation-database` has the single key `uri` containing the PostgreSQL
   connection URI and required TLS settings. The Job and Server read the same
   restricted file outside the home. Preserve that mount path across upgrades.
   The Secret `agentbox-organisation-env` supplies DINGTALK_CLIENT_ID and
   DINGTALK_CLIENT_SECRET. Do not pass administrative database credentials to Boxes.
3. Review and apply **only setup.yaml** to a fresh installation. It holds the
   Server at zero replicas. Wait for `kubectl -n agentbox wait --for=condition=complete
   job/organisation-initial-setup --timeout=300s`. On failure inspect the Job
   privately and leave the Server stopped. Never rerun setup on an existing home.
4. Apply **private.yaml**, wait for rollout, then run both commands below.
   Complete [private bootstrap](../README.md) through a trusted private HTTPS
   path to 7777. Here the one-use code lives under the configured home,
   at /state/home/bootstrap-code. Configure the employee roster and test sign-in.
   A private-only installation stops here.

```sh
kubectl -n agentbox exec deploy/agentbox-organisation -- node /opt/hostd/hostd.mjs org-db validate
kubectl -n agentbox exec deploy/agentbox-organisation -- node /opt/hostd/hostd.mjs org-db status
```

## Optional public entry

Remove any public mapping to 7777. Arrange an independent private recovery path.
Apply **pilot.yaml** and verify readiness before changing the edge. Install site
certificate and key separately at the two relative Nginx TLS references or edit
the rendered copy. Include site.conf in the http context. It assumes a dedicated
listener. Merge existing default-host rejection, rate limits and bot rules on
shared infrastructure. Preserve stricter controls. Avoid request-bearing logs.
Test with nginx -t before reloading. No TLS material is distributed.

Check from an allowed browser network that /api/v1/meta and /api/v1/auth/providers
return JSON, the application login page remains reachable, and /bootstrap, /mcp
and /api/operator-session return 404. Verify native login, a denied user, streaming
and reconnect using [PUBLIC-PILOT](../PUBLIC-PILOT.md). Confirm private Box
connectivity separately. A healthy probe alone does not verify authentication.

To withdraw public access, disable the external route first, restore the private
network policy, remove the dedicated Pilot Service and policy if owned by this
installation, then apply private.yaml. Applying a smaller manifest alone leaves
old objects behind. Never apply the whole output directory or use setup to roll
back. Preserve new writes, database schema compatibility, PVCs and Box pins.

For existing installations compare the actual home, database URI mount, RBAC,
volumes, image digests and network rules before adopting any part. Never change
the home to an empty directory during an upgrade. Preflight free space on the
actual backup and staging mounts, retain a verified rollback copy off the system
disk, and test restore privately before replacing a working deployment.

## Local check

Run `bash check.sh` with Ruby, curl, OpenSSL and Nginx in addition to the render tools.
It checks the three rendered stages and exercises Nginx over loopback with disposable TLS
material. It neither starts a cluster nor authenticates an employee.
