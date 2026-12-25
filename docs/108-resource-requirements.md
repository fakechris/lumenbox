<!-- doc: 108-resource-requirements
     title: Resource requirements and capacity sizing
     family: guide
     status: current
     updated: 2026-12-13
-->
# Resource requirements and capacity sizing

What one box, one server and the desktop app need in CPU, memory and disk, across a Kubernetes
cluster and a personal machine. Every default below comes from the deployment manifests
(`deploy/kubernetes/`), the allocation policy (`src/control/policy.ts`), the box launchers
(`src/control/kube-box.ts`, `src/box/docker.ts`, `src/box/box-cpus.ts`), and the desktop shell
(`electron/main.cjs`).

## 1. At a glance

| Component | CPU | Memory | Disk |
|---|---|---|---|
| **Kubernetes server pod** (`organisation.yaml` or `control-plane.yaml`) | Unset in manifest; recommend `250m–500m` request, `1–2` cores limit | Unset in manifest (`1Gi` request / `4Gi` limit when `quota.yaml` is applied); `512Mi–2Gi` is enough in practice | Organisation: `20Gi` RWO PVC, sized by head count (§2.4); control plane: `1Gi`. Plus ~1.6 GB node image cache |
| **Kubernetes box pod** (one per box or per tenant) | Unset by default (`staticPolicy`); recommend `2` request / `4` limit on shared nodes | **`4Gi` request and limit** by default (`AGENTBOX_K8S_MEMORY`, includes `1Gi` `/dev/shm`); `2Gi` practical minimum for a single desktop | Organisation sandbox: **`20Gi` total** by default, two `10Gi` RWO PVCs (`work`, `config`; `AGENTBOX_K8S_STORAGE`). Control-plane tenant: **`30Gi`**, a third for `hostd`. Plus ~1.6 GB node image cache |
| **Desktop app (remote connections only)** | 2+ cores (< 5% of one core when idle) | ~0.4–1.2 GB steady state; renderer auto-recycles above `2048 MB` (`LUMENBOX_MEMGUARD_MB`) | ~380 MB unpacked app (~140 MB `.dmg`), ~1–2 GB free space including logs and local state |
| **Desktop app + local Docker box** | Box capped at `max(2, floor(engine_cores / 2))` cores (`AGENTBOX_CPUS`); **4 cores minimum, 8+ cores recommended** on the machine | Box capped at `4g` (`AGENTBOX_MEMORY`); **8 GB RAM minimum, 16 GB+ recommended** on the machine | ~0.4 GB app + ~1.6 GB box image + Docker volumes; **10 GB free minimum, 25 GB+ recommended** |

### Sizing parallel work

Each `Orchestrate` plan runs up to four items at once by default. Set
`AGENTBOX_ORCHESTRATE_CONCURRENCY` on the host to a positive integer and restart it to
change the number of slots per plan. For example, with eight slots a 500-item plan can
work on eight items while the rest wait. Simultaneous plans each have their own slots.
Choose a value that fits the provider's rate limits and the box's available memory.
The list must fit the model's tool call and the combined answers must fit the receiving
model's context. Ask for concise item reports or use smaller plans for long answers.

Item count alone does not require approval by default. To opt in, set
`AGENTBOX_ORCHESTRATE_CONFIRM_AT=20` to request confirmation above 20 child turns,
including any final summary. Zero or an invalid nonempty threshold asks for every plan. Existing pending approvals still
need an answer. Tool permissions and any configured spending limits continue to apply.

## 2. Kubernetes deployments

Both Kubernetes topologies — an organisation server (`deploy/kubernetes/organisation.yaml`, one
pod per box via `src/box/kubernetes-box.ts`) and the multi-tenant control plane
(`deploy/kubernetes/control-plane.yaml`, one pod per tenant via `src/control/kubernetes.ts`) —
create box pods through `KubeBoxes` (`src/control/kube-box.ts`) and size them through
`AllocationPolicy` (`src/control/policy.ts`).

### 2.1 Per-box pod resources

- **Memory (`AGENTBOX_K8S_MEMORY`, default `4Gi`).** `staticDecision()` sets `memoryRequest` and
  `memoryLimit` to the same value (`4Gi`), giving the container guaranteed memory reservation at
  schedule time. Every box pod also mounts `/dev/shm` as an in-memory `emptyDir`
  (`medium: Memory`, `sizeLimit: 1Gi`), which Kubernetes counts against the container's memory
  limit. Inside the box, each background shell job is capped at `BOXD_JOB_MEMORY_MB=1024` (1 GiB
  RSS, polled every 3 s).
- **CPU (unset by default).** `staticDecision()` omits `cpuRequest` and `cpuLimit` so boxes can
  burst on idle cores; inside the box, agent work runs at `BOXD_AGENT_NICE=19` behind the desktop
  and VNC processes. If your namespace enforces a CPU `ResourceQuota`, supply defaults through a
  `LimitRange` or replace `staticPolicy()` with explicit `cpuRequest` / `cpuLimit` (for example
  `cpuRequest: "2"`, `cpuLimit: "4"` for compute-heavy tiers; see
  [ONBOARDING.md](../deploy/kubernetes/ONBOARDING.md#6-capacity)).
- **Persistent volumes (`AGENTBOX_K8S_STORAGE`, default `10Gi` per PVC).** Each claim is
  `ReadWriteOnce` and sized identically; which claims a box gets is its caller's choice
  (`KubeBoxesOptions.volumes`):
  1. `<box>-work` mounted at `/home/box/work` — agent workspace, desktop recordings, job logs and
     exec spool. Every box.
  2. `<box>-config` mounted at `/home/box/.config` — Chromium profiles, logins and desktop config.
     Every box.
  3. `<box>-hostd` mounted at `/home/hostd/.agentbox` — in-box orchestrator state. Only a
     control-plane tenant's box (`TENANT_VOLUMES`, `src/control/kubernetes.ts`), which runs its own
     orchestrator. An organisation's sandbox (`BOX_VOLUMES`, `src/box/kubernetes-box.ts`) does not
     get it: the server is its orchestrator, and the box image writes the path only with
     `AGENTBOX_HOST_ENABLED=1` (INV-2349). So **`20Gi` per organisation sandbox, `30Gi` per tenant**.
     A sandbox created before 0.4.14 may still hold a `hostd` claim; it is deleted with the
     sandbox's data, or by hand (docs/releases/v0.4.14.md).
- **Work-volume retention and low-disk waterlines (`docs/06-deployment.md` §4).** `boxd` bounds
  its own disk growth on `/home/box/work`: ended job logs keep 7 days / `1024 MB`
  (`BOXD_LOG_KEEP_MB`), desktop recordings keep 14 days / `2048 MB` (`BOXD_RECORDINGS_KEEP_MB`),
  the exec spool keeps 1 day / `512 MB` (`BOXD_SPOOL_KEEP_MB`), and one job may write at most
  `1024 MB` (`BOXD_JOB_OUTPUT_MAX_MB`). When free space on `/home/box/work` drops below
  `max(512 MiB, 5%)`, new background jobs and recordings are refused (`BOXD_RECORDINGS_MIN_FREE_MB=512`),
  and `box-doctor` warns below `1024 MB` free and fails below `200 MB` free.
- **Node image cache.** Each worker node needs ~1.6 GB of node ephemeral storage for the unpacked
  Debian 12 box image (~750 MB compressed pull). Keep ~4 GB free on the node filesystem when
  pre-pulling a new release tag alongside the current one (`scripts/k8s-prewarm.ts`).

### 2.2 Control-plane and organisation server pods

Both `agentbox-control` and `agentbox-organisation` run a single replica (`replicas: 1`,
`strategy: Recreate`) because state lives on one `ReadWriteOnce` volume (`/state`). Neither sits
in the compute or browser path of a box:

- **CPU and memory.** A single Node.js 22 process (`/opt/hostd/hostd.mjs`) handles HTTP/WebSocket
  routing, channel sockets, authentication and model-relay streaming. Plan `250m–500m` CPU request
  (`1–2` cores limit) and `512Mi–1Gi` memory request (`2Gi` limit; `quota.yaml`'s `LimitRange`
  assigns `1Gi` request / `4Gi` limit when the manifest leaves resources unset).
- **State storage.** The organisation server's `agentbox-organisation-state` requests `20Gi`:
  it holds everything the organisation's agents say and do, and how big it needs to be depends on
  how many people use it and how hard (§2.4). The control plane's `agentbox-control-state` stays
  at `1Gi`: it holds only the SQLite store of tenants, boxes and audit, because each tenant's
  conversations live on that tenant box's own `hostd` volume (§2.1).

### 2.3 Namespace quota and node sizing

`deploy/kubernetes/quota.yaml` ships an optional namespace ceiling for an organisation of
**15 members**, one sandbox each, plus the server pod at default sizes; the three lines agree:

- `requests.memory: 64Gi` and `limits.memory: 64Gi` (15 × `4Gi` sandboxes + the server's `4Gi`
  LimitRange limit)
- `persistentvolumeclaims: "31"` (2 PVCs × 15 sandboxes = 30, plus `/state`)
- `requests.storage: 320Gi` (15 × 2 × `10Gi` = 300Gi, plus the `20Gi` `/state`)

A sandbox kept after its member left still holds its two claims and `20Gi` without a pod: add that
per kept sandbox. A control-plane namespace sizes a tenant at 3 claims and `30Gi`.
- `LimitRange` container ceiling: `defaultRequest: 1Gi`, `default: 4Gi`, `max: 8Gi`

Worker node sizing: reserve kubelet / system daemon overhead before dividing node RAM by `4Gi`.
An `8 GiB` node comfortably schedules **1** default `4Gi` box; a `32 GiB` node (8 vCPU) schedules
**6–7** boxes; a `64 GiB` node (16 vCPU) schedules **13–14** boxes.

### 2.4 Organisation server state: capacity per person

**This is an estimate, reasoned from the code and from the sizes `docs/05-data.md` records, not
a measurement of a real organisation.** Replace it with your own numbers after a month: the Team
pane's notice (below) and `du -sh /state/*` inside the pod say what is actually growing.

Everything under `AGENTBOX_HOME` (`/state`) is the server's; what the boxes hold is not. What a
person sends in a chat and what an agent hands back through a chat's outbox land in that person's
box, under `/home/box/work/chats/` on the box's `work` volume (§2.1), not here. What does land
here, per person, and what bounds it today:

| What (`docs/05-data.md`) | Bound today | Light | Moderate | Heavy |
|---|---|---|---|---|
| Conversations: `agents/<id>/` transcripts (docs/05 §2.2), images stripped | none — kept for good, by design | 0.5 MiB | 3 MiB | 15 MiB |
| Long tool results and fetched pages: `results/`, `fetched/` (docs/05 §2.7) | 90 days (`AGENTBOX_FETCHED_RETENTION_DAYS`) | 1 MiB | 10 MiB | 80 MiB |
| Copies of what tasks delivered and conversations were sent: `deliverables/` (docs/05 §2.7a) | `keptFilesLimitMB` (2 GB): past it the oldest sent copies go; one copy per digest; removed with an agent deleted with its records or by `Forget` | 2 MiB | 15 MiB | 100 MiB |
| Ledgers that are records: `turns.jsonl`, `policy.jsonl`, `ingress.jsonl` and their monthly archives, `messages.jsonl`, `vault-audit.jsonl`, the audit ledgers (docs/05 §2.3a, §2.4.1) | none — archived, never dropped | 0.5 MiB | 3 MiB | 15 MiB |
| **Per person per month** | | **~5 MiB** | **~30 MiB** | **~210 MiB** |

*Light*: a few conversations a week, no computer use. *Moderate*: conversations every working day,
some browsing, a handful of delivered files a month. *Heavy*: daily computer use and long tasks
(docs/05 §2.2 measured ~180 KB of transcript for one heavy day), many long tool results, tens of
delivered files a month. The deliverables row is the widest guess: it is whatever files your people
ask for, kept whole.

On top of the per-person rows, a fixed part of a few hundred MiB at most: the feeds that cap
themselves — `changes.jsonl` (30 days, at most 200,000 lines, tens of MiB), `usage.jsonl` (20,000
records, and at most 32 MB of older ones added up), `activity.jsonl` — plus `config.json`, the roster, skills and templates.

**What retention exists today, and what it does to the size.** Little. Only `results/` and
`fetched/` age out (90 days), so their row stops growing after three months; every other row grows
with use for as long as the organisation runs. Lowering `AGENTBOX_FETCHED_RETENTION_DAYS` shrinks
only that row. Transcripts and record ledgers are kept on purpose (docs/05 §7); deliverables leave only with
what owns them, and sent copies also past `keptFilesLimitMB` (docs/05 §2.7a) — set it with the volume. So size the volume for the time you mean to run before you next look at it:

| People | Light, 1 year | Moderate, 1 year | Heavy, 1 year |
|---|---|---|---|
| 20 | ~1 GiB | ~6 GiB | ~35 GiB |
| 50 | ~2 GiB | ~14 GiB | ~90 GiB |
| 200 | ~8 GiB | ~55 GiB | ~350 GiB |
| 500 | ~19 GiB | ~140 GiB | ~880 GiB |

(Per person and year: the rows that keep everything × 12, plus the 90-day row × 3 — about 40 MiB
light, 280 MiB moderate, 1.8 GiB heavy; add the fixed part.) The `20Gi` default in
`organisation.yaml` is about **70 people for a year at moderate use**, or 10 heavy ones.

**Backups are not on this volume unless you put them there.** `AGENTBOX_BACKUP_HOURS` copies the
whole home each time to `AGENTBOX_BACKUP_DIR`, by default `<home>-backups` (`/state-backups`),
which in this manifest is the container's own filesystem and is lost with the pod. Point it at a
second volume or external storage; if you point it inside `/state`, multiply the size above by
`AGENTBOX_BACKUP_KEEP + 1` (default 8).

**When it fills.** The server reads the volume's fullness with `statfs` every ten minutes
(`src/host/disk-watch.ts`; also on the desktop app, for the volume holding `~/.agentbox`). Past
**85%** an Admin sees a notice at the top of Settings → Team: how full, how much is left, and the
home's largest entries; members never see it. Past **95%** the notice turns red and the server logs
`disk: the volume holding /state is N% full`. Each level also needs little room left in bytes
(INV-2364): under **20 GiB** for the notice, under **2 GiB** for red. On the 20Gi volume as shipped
the percentage decides (85% leaves 3 GiB, 95% leaves 1 GiB); on a 1 TB desktop disk 98% still
leaves 16 GB, which is "nearly full", not "about to fail". The notice names the remedy for the
volume it is on: grow the PVC on Kubernetes, clear or enlarge this computer's disk otherwise. A full volume stops transcripts, messages and audit
lines from being written; Admin acts that give access are then refused until their audit line can
be written (docs/111 §3).

**Growing the claim.** A claim can grow and never shrink. Check that its StorageClass allows it:

```bash
kubectl get storageclass "$(kubectl -n agentbox get pvc agentbox-organisation-state -o jsonpath='{.spec.storageClassName}')" \
  -o jsonpath='{.allowVolumeExpansion}{"\n"}'
```

If that prints `true`, raise `storage` under `agentbox-organisation-state` in `organisation.yaml`
and `kubectl apply -f organisation.yaml` (or patch the claim directly with
`kubectl -n agentbox patch pvc agentbox-organisation-state -p '{"spec":{"resources":{"requests":{"storage":"50Gi"}}}}'`).
Most CSI drivers grow the filesystem online; if `kubectl -n agentbox describe pvc
agentbox-organisation-state` shows `FileSystemResizePending`, restart the pod with
`kubectl -n agentbox rollout restart deployment/agentbox-organisation`. If the class does not
allow expansion, take a backup (`docs/06-deployment.md` §7), create a larger claim under a new
name, copy `/state` into it with a one-off pod while the Deployment is scaled to 0, and point the
Deployment's `claimName` at it. Keep the old claim until the server has started on the new one:
it holds `ui-token`, and a new token signs everyone out.

## 3. Box memory floor: desktop + Chromium breakdown

When sizing boxes below the `4Gi` default, the floor is set by the X11 desktop stack plus
Chromium with accessibility enabled.

### 3.1 Measured baseline inside a running box

Measured on the Debian 12 box image at `1280×800×24` (`docker/box/Dockerfile`, `start-display`,
`box-chrome`):

| Layer | Resident memory (RSS) | What runs |
|---|---|---|
| **Daemon + 1 idle desktop (no browser)** | **~190 MiB** | `boxd` (~55 MiB), driving + view-only VNC stacks (`2 × websockify` ~59 MiB, `2 × x11vnc -noxdamage -noshm` ~29 MiB), `Xvfb` (~21 MiB), `xfwm4` (~21 MiB), `plank` (~13 MiB), `xwatchdog` (~11 MiB), `at-spi` bus + `picom` + `dbus` + `autocutsel` (~25 MiB) |
| **In-box orchestrator (`hostd`, when enabled)** | **+120–250 MiB** | Present when `AGENTBOX_HOST_ENABLED=1` (control-plane tenant pods and `--with-host` Docker boxes); absent on externally driven personal boxes |
| **Chromium base (`box-chrome`, blank / simple page)** | **+250–350 MiB** | Browser process, network/storage utilities, and software rasterizer (`--no-sandbox --disable-gpu --disable-dev-shm-usage`, no GPU in container) |
| **Active web applications (1–5 complex SPA tabs)** | **+300–900 MiB** | `box-chrome` sets `ACCESSIBILITY_ENABLED=1` and `--force-renderer-accessibility` so `box-ax` can read the AT-SPI tree (`docs/solutions/chromium-156-needs-accessibility-enabled.md`), which adds ~30–50% to renderer memory on DOM-heavy pages |
| **Capture and tool spikes** | **+80–250 MiB** | `ffmpeg -f x11grab` WebP frame capture, `box-ax` queries, and shell commands |

Idle desktops are reclaimed after **15 minutes** without operations, viewers or pins
(`BOXD_DESKTOP_IDLE_MS`, `src/boxd/desktop-resources.ts`), returning a dormant display's X11 and
VNC memory until the next turn touches it.

### 3.2 Minimum memory tiers per box

| Box memory limit | Viable workload | Tuning notes |
|---|---|---|
| `1Gi` | Headless shell or bare X11 desktop without modern web apps | Opening DOM-heavy pages with `--force-renderer-accessibility` + screenshot capture risks renderer OOM kills |
| **`1.5Gi`** | **Hard floor** — externally driven box (no `hostd`), **1 desktop**, Chromium with **1–2 light tabs**, no heavy build jobs | Set `BOXD_JOB_MEMORY_MB=384` so a background command cannot starve Chromium |
| **`2Gi`** | **Practical minimum** — **1 desktop**, Chromium with **3–5 modern SPA tabs**, normal CUA capture and light CLI work (`2.5Gi` if `AGENTBOX_HOST_ENABLED=1`) | Lower `BOXD_JOB_MEMORY_MB` from `1024` to `512` so one shell job cannot claim half the container |
| **`4Gi` (default)** | **Standard multi-agent box** — `hostd` + **2–3 concurrent agent desktops** (each display `:N` runs its own Xvfb, VNC stack and `box-chrome` profile) + `1 GiB` build/test jobs | Matches `AGENTBOX_MEMORY=4g` and `AGENTBOX_K8S_MEMORY=4Gi` |
| `8Gi` | Heavy repository builds, data workloads, or 4+ concurrent browser-driving agents in one box | Aligns with `quota.yaml`'s `LimitRange` `max: 8Gi` |

## 4. Desktop app (Electron) requirements

The desktop app (`electron/main.cjs`) has two resource profiles depending on the machine use
chosen on first run (`docs/96-box-hosts.md` §3): connecting to remote installations only, or
running a Docker box on this computer.

### 4.1 The Electron shell and local orchestrator (without local Docker)

When the person works purely in remote Kubernetes organisations or attached remote VMs, this
computer runs only the Electron shell and its local Node children:

- **CPU.** Any modern dual-core or better processor; idle load is under 5% of one core. The shell
  runs the Electron main process, one renderer window, and (when a personal installation is
  present) two `ELECTRON_RUN_AS_NODE` children (`web` and `supervision`), plus a 20-second count
  poll per connected organisation (`electron/installation-views.cjs`).
- **Memory.** Steady-state footprint is **~400 MB–1.2 GB** (~200–400 MB across main + `web` +
  `supervision`, plus the Chromium renderer). A built-in **renderer memory guard**
  (`electron/main.cjs`, `LUMENBOX_MEMGUARD_MB`, default `2048` MB) checks `vmmap` physical
  footprint every 10 minutes and reloads the stateless UI once an active turn finishes if Chromium
  pools exceed **2 GB**. Each connected organisation opens an isolated in-memory `WebContentsView`
  (`cache: false`), adding roughly **150–300 MB** while loaded.
- **Disk.** The packaged `.dmg` / `.zip` is **~140 MB**; unpacked in `/Applications/LumenBox.app`
  (`asar: false` in `package.json`), the app occupies **~370–380 MB**. Logs under
  `~/Library/Logs/LumenBox/` (`server.log`, `supervision.log`) rotate at `5 MB` keeping one `.1`
  copy (~20 MB ceiling). Local state in `~/.agentbox` (config, tokens, JSONL transcripts and up to
  7 backups when enabled) fits comfortably inside **1–2 GB** of free disk space.

### 4.2 Personal machine or organisation node (with a local Docker box)

Running the default local box (`agentbox-box`) adds Docker Desktop or OrbStack plus the Linux box
container (`src/box/docker.ts`, `src/box/box-cpus.ts`):

- **CPU.** `ensureCpuLimit()` caps the box container at **half the Docker engine's cores, with a
  floor of 2 cores** (`Math.max(2, Math.floor(NCPU / 2))`), adjustable live via `AGENTBOX_CPUS` or
  Settings → Boxes (`boxCpus`). Plan **4 cores minimum** on the machine (2 for the box, 2 for the
  OS and Electron) and **8+ cores recommended** (Apple Silicon M-series or 8-core x64).
- **Memory.** `docker run` sets `--memory 4g` (`AGENTBOX_MEMORY`) and `--shm-size 1g`. Including
  macOS, the Linux VM inside Docker Desktop / OrbStack, and the Electron shell:
  - **Minimum machine RAM:** **8 GB** (tight with a `4g` box; lower `AGENTBOX_MEMORY=2g` if the
    machine runs other heavy apps and only needs one agent desktop).
  - **Recommended machine RAM:** **16 GB or 32 GB** (comfortable headroom for a `4g` box, the
    Electron app, and local development tools).
- **Disk.** The unpacked box image takes **~1.6 GB** inside the Docker VM (~750 MB download), on
  top of the ~0.4 GB `.app` bundle, Docker's own VM base disk, and the `agentbox-box-work` /
  `agentbox-box-config` named volumes:
  - **Minimum free disk space:** **10 GB+** (below `512 MiB` free on the work volume, recordings
    and new background jobs stop).
  - **Recommended free disk space:** **25 GB+** so box image upgrades (`Apply update`, which pulls
    the new image before recreating the container and keeps the old tag for rollback) and workspace
    artifacts never hit the low-disk waterline.
