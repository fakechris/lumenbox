<!-- doc: 120-routines-and-the-desktop
     title: Routines and the desktop: a routine borrows a desktop of its own, with the agent's login copied in
     family: decision
     status: current
     updated: 2026-12-04
-->

# Routines and the desktop: a routine borrows a desktop of its own, with the agent's login copied in

INV-2684. Decided by Chris on 2026-12-04, as an accepted amendment to the item's contract.

## 1. What happened

An agent has one desktop, offered in its main conversation only: a conversation beside the main one runs at the same
time, and two drivers on one screen type into each other's windows and read each other's screenshots.

Until docs/117 §3.1 a routine that reported to no chat ran in the main conversation, so it had the desktop and took its
turn with the person's. Since then every routine runs in a conversation of its own, beside the main one, and a routine
that needed the screen lost it without a word in its file or its run.

Two directions were written into the item: no routine has a desktop (A), or a routine that declares the desktop takes the
agent's own and the host keeps the screen to one driver (B). B was built (draft pull request #1080) and set aside: while
the routine ran, a person who asked the agent to use its desktop was refused. The ruling is a third direction.

## 2. The experiment it rests on

Run before anything was built, in a throwaway box from the release image (0.4.17: Chromium 156, Debian trixie, Node
22.20). Two desktops were brought up through boxd; a local HTTP server in the box set a one-year cookie and a
`localStorage` value at `/login` — a stand-in for a login — and recorded only whether later requests carried it.

- **How the box's Chromium seals cookies.** `box-chrome` passes no `--password-store`, and the box runs no keyring
  (no gnome-keyring, kwallet or secret service). `Local State` holds no `os_crypt.encrypted_key`. Every cookie is
  sealed `v10`: Chromium's basic store on Linux, with a fixed key that is the same for every profile. A cookie database
  copied from one profile into another opens there, so the copy keeps the login, and `Local State` is not needed.
- **Where.** This Chromium keeps cookies in `Default/Cookies` (newer ones use `Default/Network/Cookies`; both are looked
  for), in `journal_mode=delete` and not exclusively locked, so another process can read it while the browser runs. It
  writes cookies in batches: a login seconds old may not be on disk yet.
- **Copying while the agent's browser runs** — the normal case. SQLite's backup in a single step (`rate: -1`, one read
  lock for the whole copy) gave a consistent copy; against a process committing transactions without pause, 40 of 40
  copies passed `PRAGMA integrity_check`. The same backup in steps restarted at every commit and did not finish in two
  minutes. A plain `cp` also passed that run, but promises nothing: it can read half a commit. Local storage is LevelDB,
  whose files are appended to and never rewritten in place: every file but `LOCK` is copied.
- **The result.** With the agent's browser on desktop 2 still running, its cookie database and local storage were
  copied into a fresh profile for desktop 3, and the browser started there. The server received the cookie, and the page
  read the `localStorage` value. The source's cookie database had the same SHA-256 before and after.
- **End to end**, with the code in this change built into boxd in the same box: `POST /displays/borrow` lent desktop 5
  from desktop 2 (copied: the cookie database and four LevelDB files); boxd's own browser launch on desktop 5 opened the
  test page logged in; borrowing desktop 5 again was refused as running, and copying from another owner's desktop was
  refused; `POST /displays/return` answered `stopped: true`, and afterwards no browser, X server or owner record was left
  for desktop 5 and its profile was gone. The agent's browser on desktop 2 ran throughout and its cookie database was
  unchanged.
- **What one more desktop costs**, summing the memory of the 19 processes of an extra desktop (X server, window manager,
  two VNC servers, two noVNC proxies, the dock, the accessibility bus and the rest): 146 MB proportional set size with
  no browser (322 MB resident), and 348 MB with the browser open on a small page (875 MB resident; the browser alone
  217 MB). The container's own figure fell by about 170 MiB when that browser was closed. About a third of a gigabyte
  for each run while it lasts, more on real pages.

## 3. The rule

1. **Declared, not default.** A routine has a desktop only when its file declares one: `allowed-tools:` naming a desktop
   tool — `computer` or one of the `browser_…` tools (INV-691: a routine is offered only the tools it names). No new key.
2. **Borrowed, per run.** A declaring routine's run borrows a free desktop on its agent's box: never the agent's own,
   never one another agent has, never one lent to another run. The registry's search for a free index is the one
   (`nextDisplayIndex`, told which are lent); the loan is written in the display lease, which is where "which desktop does
   this turn drive" is answered — the one lent to its conversation, else the agent's own. The run's turns are offered the
   desktop tools bound to that desktop.
3. **The agent's own desktop is untouched.** A person can ask the agent to use its desktop at any moment during a run;
   the call goes to the agent's own desktop and is neither refused nor queued.
4. **One login, copied one way.** The person logs in once, on the agent's own desktop. Before the borrowed desktop's
   browser starts, the box copies into its profile the cookie database (by the single-step backup) and local storage — not
   history, downloads, saved passwords, settings or `Local State`. Nothing is ever copied back.
5. **Given back, however the run ends.** At the end of the run — done, failed, interrupted — the browser is closed, the
   copied profile deleted and the desktop stopped (by the same proof the idle reaper uses: only its own infrastructure is
   left, so it can be stopped). Every loan is written to `borrowed-desktops.json` in the installation's home before the
   run starts, so a host that stopped mid-run gives the desktop back when that box next connects; it never touches a
   desktop that has since become an agent's own.
6. **No free desktop** — the window is skipped, `no_free_desktop`, through the scheduler's `busy` like any other skip:
   on the run list each time, and the person told once, at the first window, by the stall path. A box that cannot lend
   (an image from before this change answers 404) fails the run with that reason.
7. **A routine that used to have the desktop is told once.** One that ran in the main conversation before routines had
   their own, and declares nothing, is told in its next run's opening what changed and what to write; the same is one
   closed line on the list of what went wrong. A skill that runs unattended, speaks of the desktop and declares none gets
   an authoring hint.

## 4. Limits and risks

- **Sites that rotate refresh tokens.** A site that hands out a new token each time one is used, and retires the old,
  can log out the agent's own browser: the borrowed copy uses the token first, and the agent's copy holds a retired one.
  The person then logs in again on the agent's desktop. Said in the manual.
- **Logins kept elsewhere.** Only cookies and local storage are copied. A site that keeps its login in IndexedDB or in
  session storage starts logged out on a borrowed desktop.
- **A login seconds old** may not be on disk yet; the next run has it.
- **Nobody watches a borrowed desktop.** It is not the agent's, so the app does not show it; what the run did is in its
  report and its history.
- **The box image.** Lending is boxd's (`src/boxd/borrowed-desktop.ts`); a box runs it only once its image is rebuilt.

## 5. Not done

- A person's takeover of a borrowed desktop, and recording one.
- A heartbeat has no file to declare anything in: it has no desktop, as since docs/117.
