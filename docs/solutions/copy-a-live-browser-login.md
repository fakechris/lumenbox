---
module: boxd
tags: [browser, chromium, cookies, sqlite, borrowed-desktop]
problem_type: runtime-error
found: 2026-12-04
---
# Copying a running browser's login: one-step SQLite backup, not `cp`, not backup in steps

**Symptom.** Copying the agent's browser login into another desktop's profile while that browser runs (the normal
case, docs/120) either risks a torn cookie database (`cp`) or never finishes: `node:sqlite`'s `backup()` with its default
of 100 pages a step ran for over two minutes against a process committing without pause, and did not complete.

**Cause.** The box's Chromium keeps cookies in `Default/Cookies` (not `Default/Network/Cookies`), in
`journal_mode=delete`, readable by another process while it runs. A plain copy can read the file in the middle of a
commit. SQLite's backup restarts from the first page whenever another connection writes the source between steps, so
in steps it may never catch up with a busy writer.

**Fix.** `backup(source, dest, { rate: -1 })` — every page in one step, under one read lock — on a source opened
`readOnly` with a busy timeout (`src/boxd/borrowed-desktop.ts` `copyLogin`). Local storage is LevelDB: copy every file
but `LOCK`. The copy opens in another profile because the box has no keyring: cookies are sealed `v10` with Chromium's
fixed basic-store key, the same in every profile, so `Local State` is not needed. A box that gained a keyring
(`--password-store=gnome-libsecret`, a secret service) would seal `v11` per keyring, and this would need revisiting.

**Verify.** `src/boxd/borrowed-desktop.test.ts` (a copy taken while commits keep landing passes `integrity_check`;
only the cookie database and local storage are copied; the source's bytes are unchanged). In a box: log in on one
desktop, `POST /displays/borrow` another from it, open the site there through `/browser` — docs/120 §2 has the run.
