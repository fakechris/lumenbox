# The box: a Linux desktop the agents share, plus the daemon that drives it.
#
# Deliberately not systemd-based: a plain entrypoint script that supervises a
# handful of processes is easier to debug and does not need a privileged container.
# Pinned by digest, not by tag: a floating tag moves, so two builds a month apart are
# two different base systems and "it worked last week" stops being evidence.
#
# A frozen digest with nothing to unfreeze it is a slow-motion CVE, so the pairing is the
# point: .github/dependabot.yml watches this file daily and opens the PR that moves the
# digest, and scripts/release-check.mjs refuses a build whose base is not pinned.
#
# The digest is written once, here. Every stage below starts from `debian-base`, so the runtime and
# the engine builder run on the same glibc and nothing can drift onto a second Debian (INV-3088).
#
# Stages (INV-3088): `system` (desktop, tools, Node) → `runtime` (the rest of the desktop, Python,
# and Chromium last) → `box`. Each engine is built in `engine-build`: the shared base plus Node,
# copied by content from `system`, so a Chromium or desktop update never reruns an engine install
# and the engine layers a user already has stay byte-identical.
# Verify /etc/os-release in the pinned image when reviewing a digest update.
FROM debian@sha256:db311a288aef4e4e0a3c2c1de9a948150774c7a16ac449fc117c899faff8902c AS debian-base

FROM debian-base AS system

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    DISPLAY=:1 \
    DISPLAY_WIDTH=1280 \
    DISPLAY_HEIGHT=800 \
    HOME=/home/box \
    RIPGREP_CONFIG_PATH=/etc/ripgreprc

# 1. The computer-use toolchain. xdotool synthesizes input, ffmpeg captures the
#    framebuffer, xrandr/xdpyinfo report geometry, xmodmap lends keycodes to
#    unmapped Unicode characters.
#
# Every apt group below is `RUN apt-install <group> <packages>`, installed from the lock COPY'd
# just before it (INV-3087). A release resolves each group natively per architecture, in this
# base, against Debian's signed indexes, before it builds (scripts/box-apt.mjs). A lock changes
# when a package changes, including a dependency or a security update, and never because a week
# went by. So an unchanged Debian keeps every layer, and an update rebuilds from its own group.
# Locks are per architecture. A local build without a recent check has none, or `unlocked`
# placeholders, and installs Debian's current versions: the trailing `*` lets a lock be absent
# (beside apt-install, which is always there), so a plain `docker build docker/box` still works.
# The resolver resolves the groups cumulatively, in file order, so every group sits on the one
# chain debian-base → system → runtime. No other stage installs a Debian package (INV-3088).
ARG TARGETARCH
ARG REQUIRE_APT_LOCK=0
COPY --chmod=0755 apt-install /usr/local/sbin/apt-install
COPY apt-install apt-lock/${TARGETARCH}/desktop.lock* /etc/lumenbox/apt-lock/
RUN apt-install desktop \
      xvfb x11vnc xdotool xauth x11-xserver-utils x11-utils xinput \
      x11-apps \
      ffmpeg \
      xfwm4 xfconf dbus-x11 \
      at-spi2-core python3-gi gir1.2-atspi-2.0 \
      novnc websockify \
      fonts-dejavu-core fonts-noto-color-emoji

# 2. General-purpose tools the agents reach for through the bash tool.
COPY apt-install apt-lock/${TARGETARCH}/tools.lock* /etc/lumenbox/apt-lock/
RUN apt-install tools \
      ca-certificates curl wget gnupg \
      git jq ripgrep less vim-tiny procps psmisc \
      python3 python3-venv \
      poppler-utils \
      sudo tini snoopy \
      tzdata \
    # ripgrep starts one thread per core by default, so on a twelve-core engine every agent scan
    # ran seven (2026-11-04). Two by default; an explicit -j still wins (INV-1557).
    # And a search of the workspace does not walk the box's own job logs and spool — even with
    # --hidden --no-ignore, which do not lift an --ignore-file — so a scan's output is not the next
    # scan's input. Naming .jobs or .spool still searches them (INV-1558).
    && printf '%s\n' '--threads=2' '--ignore-file=/etc/ripgrep-ignore' > /etc/ripgreprc \
    && printf '%s\n' '.jobs/' '.spool/' > /etc/ripgrep-ignore \
    && mkdir -p /var/log/xwatchdog \
    && printf '%s\n' \
      '[snoopy]' \
      'output = file:/var/log/xwatchdog/exec.log' \
      'message_format = "time=%{datetime} | uid=%{uid} | user=%{username} | tty=%{tty} | pwd=%{cwd} | pid=%{pid} | ppid=%{ppid} | cmd=%{cmdline}"' \
      'filter_chain = "exclude_spawns_of:start-display,box-healthcheck"' \
      > /etc/snoopy.ini \
    && printf '%s\n' \
      '================================================================' \
      ' Company operations jump box.' \
      ' Commands and window activity in this session are recorded and' \
      ' audited, bound to your enterprise identity. For company operations' \
      ' only — not for personal or private use. (docs/47)' \
      '================================================================' \
      > /etc/motd

# 3. Node.js 22 for the daemon.
#    Installs official prebuilt binary with mirror fallback — avoids Nodesource GPG / apt flakiness.
ARG NODE_VERSION=22.20.0
RUN dpkgArch="$(dpkg --print-architecture)" \
    && case "${dpkgArch}" in \
        arm64) nodeArch="arm64" ;; \
        amd64) nodeArch="x64" ;; \
        *) echo "unsupported arch: ${dpkgArch}"; exit 1 ;; \
    esac \
    && (curl -fsSL --connect-timeout 10 "https://registry.npmmirror.com/-/binary/node/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${nodeArch}.tar.gz" -o /tmp/node.tar.gz \
        || curl -fsSL --connect-timeout 10 "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${nodeArch}.tar.gz" -o /tmp/node.tar.gz) \
    && tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1 --no-same-owner \
    && rm -f /tmp/node.tar.gz \
    && node --version | grep -q "^v22\." \
    && node -e "if (typeof WebSocket !== \"function\") { throw new Error(\"no WebSocket global\") }"

FROM system AS runtime
# ARGs end at a stage boundary; the apt groups below need both again.
ARG TARGETARCH
ARG REQUIRE_APT_LOCK=0

# 4. (Chromium is the last runtime layer, at "9." below, INV-3088.)

# 5. Two unprivileged users, not one.
#
#    `box` is the agent: its shell, its desktop, its browser. It has sudo, because
#    installing something it needs is expected.
#
#    `hostd` is the orchestrator, when it runs in here rather than on someone's laptop. It
#    is a separate uid so its state — transcripts, the desktop-owner tokens, the model
#    credential — is not simply lying in the agent's own home directory.
#
#    Worth being exact about what that does and does not buy: `box` has passwordless sudo,
#    so an agent that decides to read hostd's files can. What the split removes is the
#    accidental case, and it makes the intent explicit for the day the credential moves
#    behind a relay and the boundary becomes real.
RUN useradd --create-home --shell /usr/sbin/nologin --uid 1001 hostd \
    && useradd --create-home --shell /bin/bash --uid 1000 box \
    && echo "box ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/box \
    && chmod 0440 /etc/sudoers.d/box \
    && mkdir -p /home/box/work /opt/boxd \
    && chown -R box:box /home/box \
    # Xvfb binds its socket here and cannot create the directory as non-root.
    && mkdir -p /tmp/.X11-unix \
    && chmod 1777 /tmp/.X11-unix

# 6. (The context COPYs live at the end of this file — see "build-context payloads" there.)

# 1337 is the daemon; 7777 is the web UI when the orchestrator runs in here.
EXPOSE 1337 7777

# 7. A desktop a person would recognise.
#
#    xterm: useful to the agent in its own right — some things are easier in a
#    visible shell — and it gives the smoke test a text sink, so typing can be
#    verified end to end rather than only checking the keymap machinery ran.
#
#    pcmanfm draws desktop icons and is the file manager they point at. An empty
#    desktop is not just unfriendly: with nothing on screen there is no way to tell
#    a working box from a broken one at a glance, and that is the first thing anyone
#    checks. It also gives a vision model landmarks to orient by.
#
#    wmctrl for window and workspace management, which xdotool cannot do.
#    adwaita-icon-theme for the GTK stock, and tango-icon-theme for the application
#    icons the launchers name (utilities-terminal, system-file-manager, web-browser):
#    Debian 13's adwaita-icon-theme 48 dropped every fullcolor application icon, so
#    the desktop and the dock went blank on the trixie bump (2026-09-02) — seen as blue
#    "missing" diamonds on the desktop and an empty dock. Tango carries them all, is
#    11 MB, and is what GTK is pointed at in settings.ini below.
#
#    fonts-noto-cjk because without it every Chinese, Japanese and Korean character
#    renders as a tofu box. It fails in the worst way for an agent: the page loads, the
#    screenshot succeeds, and the model reads a grid of empty rectangles — so it acts on
#    a page it cannot actually see. Worth ~100MB in the image; a CUA box that cannot
#    read half the web is not worth the space it saves.
#
#    xfce4-terminal and thunar rather than xterm and pcmanfm's own windows: the box is
#    something a person looks at and takes over, and xterm's 1980s defaults read as
#    broken software rather than as a terminal. pcmanfm stays, but only as the layer
#    that draws the desktop and its icons.
#
#    dconf-cli to pre-seed GTK settings that have no config-file equivalent.
#
#    picom and plank are the dock. plank needs alpha compositing for its theme, and X
#    without a compositor has no way to blend windows — each window owns its pixels on
#    the shared framebuffer and there is nothing behind them to blend with. picom gives
#    every window an off-screen buffer and combines them, which is what makes a
#    translucent dock (and shadows, and rounded corners) possible at all.
COPY apt-install apt-lock/${TARGETARCH}/desktop-apps.lock* /etc/lumenbox/apt-lock/
RUN apt-install desktop-apps \
      xterm xfce4-terminal thunar pcmanfm wmctrl dconf-cli \
      picom plank \
      autocutsel xclip \
      adwaita-icon-theme tango-icon-theme fonts-noto-cjk

# A wallpaper, generated rather than shipped: ffmpeg is already here, and a real
# gradient is the difference between a desktop that looks configured and one that looks
# like it failed to start. A flat colour reads as the latter.
RUN mkdir -p /usr/share/backgrounds \
    && ffmpeg -hide_banner -loglevel error -f lavfi \
      -i "gradients=s=1280x800:c0=0x141a26:c1=0x243050:x0=0:y0=0:x1=1280:y1=800" \
      -frames:v 1 -y /usr/share/backgrounds/agentbox.png

# 8. Desktop launchers, and a pcmanfm background matching the plain-X one.
#
#    libfm's quick_exec is what makes a launcher launch. Without it, activating a
#    .desktop file opens an "Execute File" dialog offering Execute / Execute in
#    Terminal / Open — so the icons read as broken to a person, and to an agent they
#    are a trap: a modal it has to notice and dismiss before anything happens. The
#    executable bit below is necessary but does not by itself skip the prompt.
RUN mkdir -p /home/box/Desktop /home/box/.config/pcmanfm/default \
      /home/box/.config/libfm \
    && printf '%s\n' '[config]' 'quick_exec=1' \
      > /home/box/.config/libfm/libfm.conf \
    && printf '%s\n' \
      '[Desktop Entry]' 'Type=Application' 'Name=Terminal' \
      'Exec=xfce4-terminal' 'Icon=utilities-terminal' 'Terminal=false' \
      > /home/box/Desktop/terminal.desktop \
    && printf '%s\n' \
      '[Desktop Entry]' 'Type=Application' 'Name=Chromium' \
      'Exec=box-chrome' 'Icon=web-browser' 'Terminal=false' \
      > /home/box/Desktop/chromium.desktop \
    && printf '%s\n' \
      '[Desktop Entry]' 'Type=Application' 'Name=Files' \
      'Exec=thunar /home/box/work' 'Icon=system-file-manager' 'Terminal=false' \
      > /home/box/Desktop/files.desktop \
    && printf '%s\n' \
      '[*]' 'wallpaper_mode=stretch' \
      'wallpaper=/usr/share/backgrounds/agentbox.png' 'desktop_bg=#141a26' \
      'desktop_fg=#e6e9ef' 'desktop_shadow=#000000' 'show_wm_menu=0' \
      > /home/box/.config/pcmanfm/default/desktop-items-0.conf \
    && mkdir -p /home/box/.config/plank/dock1/launchers \
    && printf '%s\n' '[PlankDockItemPreferences]' \
      'Launcher=file:///home/box/Desktop/chromium.desktop' \
      > /home/box/.config/plank/dock1/launchers/chromium.dockitem \
    && printf '%s\n' '[PlankDockItemPreferences]' \
      'Launcher=file:///home/box/Desktop/files.desktop' \
      > /home/box/.config/plank/dock1/launchers/files.dockitem \
    && printf '%s\n' '[PlankDockItemPreferences]' \
      'Launcher=file:///home/box/Desktop/terminal.desktop' \
      > /home/box/.config/plank/dock1/launchers/terminal.dockitem \
    && chmod +x /home/box/Desktop/*.desktop \
    && mkdir -p /etc/gtk-3.0 /home/box/.config/gtk-3.0 \
    && printf '%s\n' '[Settings]' 'gtk-icon-theme-name=Tango' 'gtk-theme-name=Adwaita' \
      > /etc/gtk-3.0/settings.ini \
    && cp /etc/gtk-3.0/settings.ini /home/box/.config/gtk-3.0/settings.ini \
    && chown -R box:box /home/box/Desktop /home/box/.config \
    # A copy the image owns. /home/box/.config is a volume at runtime, so it outlives
    # the image: without re-seeding from here on every start, an old volume would keep
    # shadowing whatever config a rebuilt image ships. The originals above stay, so a
    # fresh volume is still seeded by Docker with the right owner.
    && mkdir -p /usr/local/share/agentbox/skel \
    && cp -a /home/box/Desktop /home/box/.config /usr/local/share/agentbox/skel/

# X-Resource client identities are required for fail-closed idle desktop reclamation.
COPY apt-install apt-lock/${TARGETARCH}/xlib.lock* /etc/lumenbox/apt-lock/
RUN apt-install xlib python3-xlib

# Real Office/PDF writers, including their pinned transitive dependencies. Install into
# Debian's local Python directory: both ordinary python3 and system desktop scripts keep
# their existing interpreter and apt-provided gi/Xlib. The build-only venv leaves no pip
# cache or second runtime behind. No LibreOffice here: this layer generates and reads
# documents; Office-to-PDF layout rendering is a separate capability.
COPY requirements.txt /opt/box-checks/requirements.txt
RUN python3 -m venv /tmp/document-deps \
    && /tmp/document-deps/bin/pip install --no-cache-dir --no-compile --only-binary=:all: \
      --target="$(python3 -c 'import sysconfig; print(sysconfig.get_path("purelib"))')" \
      -r /opt/box-checks/requirements.txt \
    && rm -rf /tmp/document-deps
# uv (Python package & virtual-env manager) for fast, isolated Python installs.
# Placed after the heavy apt layers so bumping UV_VERSION does not bust their cache. Chromium comes
# after it: a browser security update is far more frequent than a uv bump (INV-3088).
# Debian's system Python is PEP 668 externally-managed without global pip; uv lets agents
# create /home/box/work/.venv or run `uv run --with ...` cleanly on both amd64 and arm64.
ARG UV_VERSION=0.7.12
RUN dpkgArch="$(dpkg --print-architecture)" \
    && case "${dpkgArch}" in \
        arm64) uvArch="aarch64" ;; \
        amd64) uvArch="x86_64" ;; \
        *) echo "unsupported arch: ${dpkgArch}"; exit 1 ;; \
    esac \
    && curl -fsSL --connect-timeout 15 "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${uvArch}-unknown-linux-gnu.tar.gz" -o /tmp/uv.tar.gz \
    && tar -xzf /tmp/uv.tar.gz -C /usr/local/bin --strip-components=1 --no-same-owner \
    && rm -f /tmp/uv.tar.gz \
    && uv --version | grep -q "^uv ${UV_VERSION}"

RUN printf '\n%s\n' \
      'shopt -s histappend' \
      'if [[ $HOME == /home/box ]]; then HISTFILE="$HOME/.config/.bash_history"; fi' \
      'HISTSIZE=10000' \
      'HISTFILESIZE=20000' \
      'HISTCONTROL=ignoreboth' \
      'PROMPT_COMMAND=("${PROMPT_COMMAND[@]}" "history -a; history -n")' \
      >> /etc/bash.bashrc \
    && sed -i '/^HIST\(SIZE\|FILESIZE\)=/d' /home/box/.bashrc \
    # A search of the workspace does not walk the installed packages below either (INV-1558).
    && printf '%s\n' '**/.lumenbox/tools/' >> /etc/ripgrep-ignore

# 9. Chromium for browser work, the last layer of the runtime (INV-3088). Installed from Debian
#    rather than Google's repo so the image builds on both amd64 and arm64. Chromium updates far
#    more often than anything above it, so it goes after the desktop, the tools, Python and uv.
#    A browser security update then rebuilds this group and the payload layers after it. The
#    desktop, Python and engine layers stay as they were. Its lock holds only what Chromium adds:
#    the GTK, X and font libraries it shares with the desktop are already installed by the earlier
#    groups, so they stay in those reusable layers. A change to one of them changes that group's
#    lock, and the release log lists it (scripts/box-apt.mjs lockSummary).
#
# Chromium's managed policy, written first, in its own small layer that a browser update leaves
# alone (dpkg does not touch a file no package owns). Two things it turns off, both of which are
# traps for an agent rather than merely untidy:
#
# The "unsupported command-line flag: --no-sandbox" infobar. The flag is deliberate — the
# container is the security boundary here, and giving Chromium's own sandbox what it needs
# would mean handing the container SYS_ADMIN or an unconfined seccomp profile, which is a
# worse trade. The bar itself shifts the page down, sits over content, and reappears on
# every launch, so it is something the model has to notice and dismiss forever.
#
# The default-browser and first-run prompts, for the same reason: a modal on first launch
# is a step no agent should have to discover.
#
# Managed policy rather than flags, because flags do not reach the warning bar.
RUN mkdir -p /etc/chromium/policies/managed \
    && printf '%s\n' '{' \
      '  "CommandLineFlagSecurityWarningsEnabled": false,' \
      '  "DefaultBrowserSettingEnabled": false,' \
      '  "PromotionalTabsEnabled": false,' \
      '  "MetricsReportingEnabled": false' \
      '}' > /etc/chromium/policies/managed/agentbox.json

# The browser and its sandbox are one group, checked together. The checks after the install fail
# the build if the policy did not survive the install, the launcher script or the browser binary
# is not there, or the sandbox helper lost its setuid bit.
COPY apt-install apt-lock/${TARGETARCH}/chromium.lock* /etc/lumenbox/apt-lock/
RUN apt-install chromium chromium chromium-sandbox \
    && test -s /etc/chromium/policies/managed/agentbox.json \
    && test -x /usr/bin/chromium \
    && test -x /usr/lib/chromium/chromium \
    && test -u /usr/lib/chromium/chrome-sandbox

# The engines' build environment: the shared Debian base plus Node, and nothing else (INV-3088).
# Node is copied by content from `system`, so a desktop or tools update that reruns the Node step
# yields the same files and leaves every engine install cached. Chromium, the desktop and Python
# are not under an engine at all. Node and npm carry their own CA store, so no Debian package is
# needed here, and the apt resolver's single chain stays intact.
FROM debian-base AS engine-build
ENV HOME=/home/box
COPY --link --from=system /usr/local/bin/ /usr/local/bin/
COPY --link --from=system /usr/local/lib/node_modules/ /usr/local/lib/node_modules/

# Each engine starts from engine-build. A new pin invalidates only
# its own npm install. Keep root's download cache out of all exported layers.
# pi runs without install hooks. mcode needs its native sqlite install hook.
# Pin every enabled engine so an upgrade cannot change delegated work underneath an installation.
# Pass e.g. --build-arg OPENCODE_VERSION=0.4.2 at build time. Empty pins leave engines disabled.
# A release pins opencode and pi only (scripts/image-release.mjs, INV-3086); claude and mcode keep
# their stages so LUMENBOX_RELEASE_ENGINES can still bake them in, and cost nothing when unpinned.
# Skills are linked into the engines' search paths. Relay credentials are supplied per run and never enter the image.
# mcode needs Node 22.19+ and a temporary MINIMAX_DATA_DIR for its per-run profile (INV-1233).
FROM engine-build AS engine-opencode
ARG OPENCODE_VERSION=""
RUN --mount=type=cache,target=/home/box/.npm \
    mkdir -p /opt/engine && if [ -n "$OPENCODE_VERSION" ]; then \
      npm install -g --prefix /opt/engine "opencode-ai@${OPENCODE_VERSION}"; \
    fi

FROM engine-build AS engine-claude
ARG CLAUDE_CODE_VERSION=""
RUN --mount=type=cache,target=/home/box/.npm \
    mkdir -p /opt/engine && if [ -n "$CLAUDE_CODE_VERSION" ]; then \
      npm install -g --prefix /opt/engine "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"; \
    fi

FROM engine-build AS engine-pi
ARG PI_VERSION=""
RUN --mount=type=cache,target=/home/box/.npm \
    mkdir -p /opt/engine && if [ -n "$PI_VERSION" ]; then \
      npm install -g --prefix /opt/engine --ignore-scripts "@earendil-works/pi-coding-agent@${PI_VERSION}"; \
    fi

FROM engine-build AS engine-mcode
ARG MCODE_VERSION=""
RUN --mount=type=cache,target=/home/box/.npm \
    mkdir -p /opt/engine && if [ -n "$MCODE_VERSION" ]; then \
      npm install -g --prefix /opt/engine "@minimax-ai/code@${MCODE_VERSION}"; \
    fi

FROM runtime AS box
# INV-1359: runtime installs must not inherit root's npm cache permissions (EACCES).
# Keep this handover after all engine installs, as checked by release-check.mjs.
RUN mkdir -p /home/box/.npm /home/box/.local && chown -R box:box /home/box/.npm /home/box/.local

# The entrypoint runs as root and drops privileges per process: the desktop and the
# daemon to `box`, the orchestrator to `hostd`. Nothing stays root.
#
# This is a change from running the whole container as `box`, and the reason that mattered
# still holds — every file the agent creates must be box-owned, or its browser profile
# breaks in confusing ways. setpriv in the entrypoint is what preserves that while making
# a second uid possible at all.
WORKDIR /home/box/work

# Covers what the running topology promises, not just boxd — see box-healthcheck.
HEALTHCHECK --interval=10s --timeout=8s --start-period=60s --retries=6 \
  CMD /usr/local/bin/box-healthcheck

# What an agent installs, on the work volume (INV-2732): the box is a container, and everything
# outside /home/box/work and /home/box/.config is the image layer, gone at the next rebuild. So
# npm's global prefix and cache, and uv's cache, tools and Pythons, live in one directory there;
# a project's virtual environment goes in the work directory by hand (`uv venv /home/box/work/.venv`).
# pip never installs outside a virtual environment, and Python ignores ~/.local.
#
# Set here, once, and after every engine install above: those belong to the image's
# /usr/local, which stays first on PATH, so a package of the same name on the volume never
# shadows a pinned engine. ENV reaches boxd and so every shell, job and delegated engine it starts;
# a login shell's PATH (Debian's /etc/profile resets it) is put back by /etc/profile.d below.
ENV LUMENBOX_TOOLS=/home/box/work/.lumenbox/tools
ENV PIP_REQUIRE_VIRTUALENV=1 \
    PYTHONNOUSERSITE=1 \
    npm_config_prefix=${LUMENBOX_TOOLS}/npm \
    npm_config_cache=${LUMENBOX_TOOLS}/npm-cache \
    UV_CACHE_DIR=${LUMENBOX_TOOLS}/uv/cache \
    UV_TOOL_DIR=${LUMENBOX_TOOLS}/uv/tools \
    UV_TOOL_BIN_DIR=${LUMENBOX_TOOLS}/bin \
    UV_PYTHON_INSTALL_DIR=${LUMENBOX_TOOLS}/uv/python \
    PATH=${PATH}:${LUMENBOX_TOOLS}/npm/bin:${LUMENBOX_TOOLS}/bin

# ── build-context payloads ───────────────────────────────────────────────────────────
#
# Keep launchers and vendor files ahead of the frequently rebuilt bundles.
COPY markdown-it.js /opt/hostd/markdown-it.js
COPY a2ui.js /opt/hostd/vendor/a2ui.js
# Data the bundle reads at runtime, beside the bundle that reads it: the catalog resolves
# personas and vendored skills against its own module directory, and a bundler has no way
# to know that. Missing, the host inside the box dies on its first import — which is
# exactly how the packaged CLI broke for a day (docs/27).
COPY catalog-data /opt/hostd/catalog-data
# Reference notes the agent reads when its computer misbehaves or when guiding a person
# through the web app: real paths only. Projected into ~/reference at every start.
COPY reference /opt/box-reference
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
COPY start-display /usr/local/bin/start-display
COPY desktop-processes /usr/local/bin/desktop-processes
COPY box-chrome /usr/local/bin/box-chrome
COPY box-ax /usr/local/bin/box-ax
COPY box-clip /usr/local/bin/box-clip
COPY box-doctor /usr/local/bin/box-doctor
COPY box-own /usr/local/sbin/box-own
COPY check-documents.py /opt/box-checks/documents.py
COPY check-documents.cjs /opt/box-checks/documents.cjs
COPY box-init /usr/local/bin/box-init
COPY box-healthcheck /usr/local/bin/box-healthcheck
COPY wait-compositor /usr/local/bin/wait-compositor
COPY vnc-probe /usr/local/bin/vnc-probe
COPY box-keepalive /usr/local/bin/box-keepalive
COPY no-system-pip /usr/local/bin/pip
COPY tools-path.sh /etc/profile.d/lumenbox-tools.sh
ARG TARGETARCH
COPY xwatchdog-${TARGETARCH} /usr/local/bin/xwatchdog
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/start-display /usr/local/bin/desktop-processes \
      /usr/local/bin/box-chrome /usr/local/bin/box-clip \
      /usr/local/bin/box-doctor /usr/local/bin/box-init /usr/local/sbin/box-own \
      /usr/local/bin/box-healthcheck \
      /usr/local/bin/wait-compositor \
      /usr/local/bin/vnc-probe \
      /usr/local/bin/box-keepalive \
      /usr/local/bin/xwatchdog \
      /usr/local/bin/pip \
    && ln -sf pip /usr/local/bin/pip3

# What root leaves in the workspace goes back to box when the sudo that made it ends (box-own says what does not).
# `optional`, so it can never change how sudo ends. The entrypoint's sweep covers a killed sudo and kubectl exec.
RUN echo 'session optional pam_exec.so quiet seteuid type=close_session /usr/local/sbin/box-own hook' >> /etc/pam.d/sudo

# npm's relative bin links travel with lib/node_modules. Merge only the
# install prefix into /usr/local, leaving postinstall state behind in the builder.
COPY --link --from=engine-opencode /opt/engine/ /usr/local/
COPY --link --from=engine-claude /opt/engine/ /usr/local/
COPY --link --from=engine-pi /opt/engine/ /usr/local/
COPY --link --from=engine-mcode /opt/engine/ /usr/local/

ARG OPENCODE_VERSION=""
ARG CLAUDE_CODE_VERSION=""
ARG PI_VERSION=""
ARG MCODE_VERSION=""
# Recreate skill links for the engines actually shipped.
RUN set -e; \
    if [ -n "$OPENCODE_VERSION" ]; then \
      test -x /usr/local/bin/opencode; \
      mkdir -p /home/box/.config/opencode; \
      ln -sfn /home/box/work/skills /home/box/.config/opencode/skill; \
      chown -R box:box /home/box/.config/opencode; \
    fi; \
    if [ -n "$CLAUDE_CODE_VERSION" ]; then \
      test -x /usr/local/bin/claude; \
      mkdir -p /home/box/.claude; \
      ln -sfn /home/box/work/skills /home/box/.claude/skills; \
      chown -R box:box /home/box/.claude; \
    fi; \
    if [ -n "$PI_VERSION" ]; then \
      test -x /usr/local/bin/pi; \
      mkdir -p /home/box/.pi/agent; \
      ln -sfn /home/box/work/skills /home/box/.pi/agent/skills; \
      chown -R box:box /home/box/.pi; \
    fi; \
    if [ -n "$MCODE_VERSION" ]; then \
      test -x /usr/local/bin/mcode; \
      mkdir -p /home/box/.agents; \
      ln -sfn /home/box/work/skills /home/box/.agents/skills; \
      chown -R box:box /home/box/.agents; \
    fi

# The image contract: what this build carries, readable by boxd (in /health) and by the host
# at box up, so "which engines does this box have" is a fact the box states rather than a
# probe. Versions are the build args above; empty means not carried.
#
# `onRequest` names the engines this image does not carry but a host may offer to install, at
# the host's pinned version on the work volume (INV-3086). The release default carries opencode
# and pi and offers claude and mcode this way; a commercial pi-only build offers none. An engine
# named here is never also carried, and a host that predates the field simply does not offer it.
ARG ENGINES_ON_REQUEST=""
RUN set -e; mkdir -p /etc/lumenbox; onRequest=""; \
    for engine in $(printf '%s' "$ENGINES_ON_REQUEST" | tr ',' ' '); do \
      case "$engine" in \
        opencode) carried="$OPENCODE_VERSION" ;; claude) carried="$CLAUDE_CODE_VERSION" ;; \
        pi) carried="$PI_VERSION" ;; mcode) carried="$MCODE_VERSION" ;; \
        *) echo "ENGINES_ON_REQUEST names $engine, which is not an engine" >&2; exit 1 ;; \
      esac; \
      if [ -n "$carried" ]; then echo "ENGINES_ON_REQUEST names $engine, which this image carries" >&2; exit 1; fi; \
      onRequest="${onRequest:+$onRequest,}\"$engine\""; \
    done; \
    printf '{"contract":1,"engines":{"opencode":"%s","claude":"%s","pi":"%s","mcode":"%s"},"onRequest":[%s],"builtAt":"%s"}\n' \
       "$OPENCODE_VERSION" "$CLAUDE_CODE_VERSION" "$PI_VERSION" "$MCODE_VERSION" "$onRequest" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
       > /etc/lumenbox/contract.json

# Independent layers so one new bundle does not invalidate its siblings.
COPY --link hostd.mjs /opt/hostd/hostd.mjs
COPY --link boxd.cjs /opt/boxd/boxd.cjs
COPY --link package.json /opt/hostd/package.json

# The image is sealed here, last: every file the image ships is older than this stamp, so what an
# update's pre-check reports as "would be lost" is only what the box wrote after it started (INV-1538).
RUN mkdir -p /etc/lumenbox && touch /etc/lumenbox/sealed

# box-init is PID 1 rather than tini, for one reason: only PID 1 sees an orphan die, and
# tini reaped every one of them and discarded the status. Everything unsupervised in here
# dies as an orphan — a browser the agent abandoned, a binary it installed and ran — so a
# process crash-looping in the box was invisible. box-init does tini's job and keeps the
# answer. It starts and restarts nothing.
ENTRYPOINT ["/usr/local/bin/box-init", "/usr/local/bin/entrypoint.sh"]
