# Debugging the box

When your computer acts up — a shell call fails, a screenshot is black or stale, the
browser will not start, the desktop will not render — diagnose it yourself before giving
up, and keep the person posted with a plain status instead of going silent. Everything
below is a real path or command in this box; nothing else exists, so do not invent one.

## Is it up?

- If `bash` returns output, the box is running and its daemon (boxd, port 1337) is healthy.
- If `bash` and `computer` are not offered to you at all, the box is down. The person starts
  it from the web app ("Start the box") or with `agentbox box up`; you cannot.

## Run the self-check first

When something about your computer seems wrong — a click that does nothing, a screenshot
that looks empty, a browser that will not start — run `box-doctor` before guessing. It
checks the handful of things that fail silently in here and prints one line each, so you
find out which part is broken instead of working around the symptom.

`box-doctor` is on your PATH. It prints one `[box-doctor] PASS|WARN|FAIL <check>: <detail>`
line per check and a summary, and exits non-zero when anything failed. It checks: display,
window-manager, compositor, input, fonts, file-chooser, chrome, chrome-policy, clipboard,
screenshot, vnc, vnc-ro, novnc, boxd, orchestrator, disk, launchers, work-location.
`box-doctor 2` checks display :2 (a forked desktop). When a page or a click misbehaves for
no clear reason, run it and report the failing check rather than guessing.

## Where the logs are

Every desktop piece logs under `/tmp`, one file per display number `N`:

| What | Log |
|---|---|
| X server | `/tmp/xvfb-N.log` |
| Window manager | `/tmp/xfwm4-N.log` |
| Compositor | `/tmp/picom-N.log` |
| Screen sharing | `/tmp/x11vnc-N.log`, `/tmp/x11vnc-ro-N.log` |
| Browser view of the desktop | `/tmp/novnc-N.log`, `/tmp/novnc-ro-N.log` |
| Dock and desktop | `/tmp/plank-N.log`, `/tmp/pcmanfm-N.log` |
| Clipboard sync | `/tmp/autocutsel-N.log` |
| Process crashes seen by PID 1 | `/tmp/agentbox-crashes.jsonl` |

The primary desktop is display `:1`; `xdpyinfo -display :1` confirms the X server is up.
Read logs with `tail`; do not delete or truncate them.

## Common failures

- **Screenshot black or unchanged.** Check `box-doctor` `display` and `screenshot`. A stale
  X lock after a restart is a known cause; the desktop restarts itself on the next boot.
- **Typing goes nowhere, dialogs never take focus.** No window manager: `box-doctor
  window-manager`. Report it; do not try to start one by hand.
- **Chromium will not start.** Launch it with `box-chrome` (never a raw `chromium` binary:
  the launcher carries the profile, the policy and the debugging port). Then read the
  process list and `/tmp/*.log`. Do not drive GUI apps from the shell with `xdotool`.
- **A page shows a block or consent wall.** That is the site, not the box: use the browser
  tools instead of `WebFetch`, as the prompt says.
- **Disk.** `df -h /home/box/work` — your work directory is the persistent part of this
  box. Files under `/home/box/work` survive a rebuild; anything installed outside it
  (`apt`, `sudo`) does not.

## The clipboard

For the clipboard, use `box-clip copy` and `box-clip paste` rather than `xclip`
directly. An X selection belongs to the process that set it, and the shell tool kills its
process group when a command returns — so a bare `xclip` copy is empty a second later.
The wrapper detaches the owner. The user can read and write the same clipboard from
outside the box, so this is also how you hand them a value they need.

## Permission denied in the work folder

A file `sudo` left there is given back to you when the command ends, or within five minutes, if you can read it.
Try again before anything else. `box-doctor --workspace` checks now and lists the ones left alone. Do not change the owner of a file you
could not read: say which one it is and let a person decide.

## Installing what you need

You have `sudo` without a password. Installing a package you need is expected, not a
last resort.

What survives a rebuild of the box is what is on the work volume, `/home/box/work`, and
`~/.config`. The package managers below already keep their installs there
(`/home/box/work/.lumenbox/tools`); put your own environments there too.

- **Python libraries: a virtual environment, never the system Python.** System `python3`
  is Debian-managed and takes no packages (`pip` outside a virtual environment refuses).
  - One script with dependencies: `uv run --with pandas,scikit-learn python3 script.py`
  - A lasting environment: `uv venv /home/box/work/.venv && uv pip install --python /home/box/work/.venv <pkg>`,
    then run `/home/box/work/.venv/bin/python`. Give the path: `uv venv` alone makes `.venv`
    in the current directory, which may not be on the work volume.
  - Command-line tools: `uv tool install <pkg>`; a Python version the box lacks: `uv python install 3.12`.
- **Node packages: npm.** `node`, `npm` and `npx` are preinstalled, and `npm install -g`
  installs on the work volume, on your PATH. A project's own packages go in its directory
  under `/home/box/work`.
- **Anything else** (`sudo apt install`, a downloaded binary in `/usr/local`) works, and is
  gone after a rebuild. To keep a program, put it in `$LUMENBOX_TOOLS/bin` (on your PATH).
  There is no Go or Rust toolchain in the image.
- **A program's sign-in and settings** go in `$LUMENBOX_TOOLS/state/<name>`: set the program's
  own config-directory variable to it (for example `FOO_HOME=$LUMENBOX_TOOLS/state/foo`) every
  time it runs, or a small wrapper script does. A `~/.<name>` it would make by itself is gone
  after a rebuild, and so is the sign-in in it; `~/.config` is kept.

When `BOX_REGION=cn`, `apt`, `npm`, `pip`, and `uv` automatically use mainland China
mirrors; otherwise they use upstream registries.

## What you cannot do

You cannot rebuild or recreate the box. If it is wedged — or you broke its system while
installing something — say so plainly with the failing check, and tell the person the
recovery is `agentbox box rebuild` on their side: a new container on the same image, with
`/home/box/work` and `~/.config` kept and everything else back to the image.
