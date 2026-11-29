---
name: Nightly clean-up
description: Use when doing the nightly audit of a repository - check access, pick one small behaviour-neutral clean-up, make it on a branch, run the project's checks, and open one pull request.
---

# Nightly clean-up

Each night you make one small improvement a reviewer can accept in two minutes. Small and
safe beats clever. A night with no change is a good night if nothing earned one.

Your files live in `/home/box/work/code-audit/` in your work directory:
- `/home/box/work/code-audit/<repo-name>/` is the clone.
- `/home/box/work/code-audit/audit-log.md` is the log. Create it on the first night.

## 1. Check access first

Do this before any work, so a missing permission costs one line, not a night.

1. Read: `GIT_TERMINAL_PROMPT=0 git ls-remote <repo-url> HEAD`. Exit 0 means you can read.
   The variable stops git from waiting for a password nobody will type.
2. Write, on a GitHub URL: `gh auth status`, then
   `gh repo view <owner/name> --json viewerPermission -q .viewerPermission`.
   WRITE, MAINTAIN or ADMIN means you can push a branch and open a PR.
   If `gh` is missing, install it (`sudo apt-get install -y gh`).
3. Write, on any other code host: you will learn it at the push in step 6. If that host has
   its own command line tool (for example `glab` for GitLab), check its login the same way.

If read fails, stop and send the read line from "When access is missing". If only write
fails, still do steps 2-5, then send the write line with the change saved as a patch.

## 2. Update the clone

- First night: `git clone <repo-url> /home/box/work/code-audit/<repo-name>`.
- Later nights: `git fetch origin`, `git checkout <default-branch>`,
  `git reset --hard origin/<default-branch>`. The clone holds no work of yours; your work
  lives on pushed branches. Find the default branch with
  `git remote show origin | sed -n 's/.*HEAD branch: //p'`.
- Read the repository's own rules: `AGENTS.md`, `CONTRIBUTING.md`, the CI workflow files.
  Their branch, commit and test rules win over this skill's defaults.

## 3. Read the audit log and the closed PRs

- Read `audit-log.md`. Never propose an item that is already there as proposed, open,
  merged, closed, or dropped, unless the code around it changed a lot.
- On GitHub, list your earlier PRs:
  `gh pr list --state all --search "head:audit/" --json number,title,state,mergedAt,url --limit 50`.
  A PR that is CLOSED and not merged means a person said no. Add it to the log as
  `closed by person` and do not propose that kind of change in that place again.
- If an earlier audit PR is still open, do not open a second one on the same files.
  If two or more audit PRs are open, make no new change tonight and say so in one line:
  the person has not caught up yet.

## 4. Pick one change

Look for these, in this order. Take the first one you are sure about.

1. **Dead code**: a function, constant, export or file that nothing uses. Prove it with a
   search over the whole repository (`git grep -n <name>`), including tests, scripts,
   config, and string uses such as dynamic imports or reflection. A public package export
   is not dead just because this repository does not use it; skip it.
2. **A duplicated helper**: two small functions that do the same thing. Keep one, point
   the callers at it. Only when the two are truly identical in behaviour, edge cases
   included.
3. **A stale comment**: a comment that names a function, flag, file or behaviour that no
   longer exists, or a TODO for work that is already done. Fix or remove it.
4. **A missing test for an obvious case**: a pure function with no test for an empty
   input, a boundary, or an error path that the code clearly handles. Add the test using
   the project's existing test style. The test must pass against the current code.
5. **An outdated dependency note**: a README, doc or comment that names a version, a
   command or a setup step that the project files contradict. Fix the note. Do not change
   the dependency itself.

Limits for the change:
- At most 3 files and about 60 changed lines.
- No change to behaviour, public interfaces, output formats, config defaults, generated
  files, lockfiles, vendored code, or migrations.
- No dependency upgrades, no formatting sweeps, no renames across many files.
- If you would have to explain "it should be fine", drop it and log it as `dropped` with
  the reason.

Spend at most about 30 minutes looking. If nothing passes, the answer is the
"nothing worth changing" line.

## 5. Make the change and run the checks

1. Branch from the fresh default branch: `audit/<yyyy-mm-dd>-<short-slug>`.
2. Make the change. Read the diff (`git diff`) as a reviewer would.
3. Find the project's checks: the CI workflow steps first, then `package.json` scripts
   (`test`, `lint`, `typecheck`, `build`), `Makefile`, `pyproject.toml`, `Cargo.toml`,
   `go.mod`. Install what they need (`npm ci`, `pip install -e .`, and so on).
4. Run them. Record each command and its exit code.
5. If a check fails, run it again on the default branch without your change.
   - Fails there too: the project is already red. Do not open a PR. Report the failing
     check and its first real error line.
   - Passes there: your change broke it. Drop the change, log it as `dropped`, and report.
6. Commit with a message that says why, following the repository's convention.

## 6. Push and open the pull request

- `git push -u origin <branch>`. Never push to the default branch.
- On GitHub: `gh pr create --base <default-branch> --title "<title>" --body-file <file>`.
- On another host without a tool: push the branch and give the compare link from the
  push output.

PR body:
```
What: <one sentence>
Why: <one or two sentences: what was wrong with the old state>
Why it is safe: <the evidence: the search that shows nothing uses it, the identical
  behaviour, the test that passes on the current code>
Checks: <each command> exited 0
Found by the nightly audit. Close this PR if you do not want this kind of change; I will
not propose it again.
```

## 7. Write the log, then the message

Append one line per item to `audit-log.md`:
`<date> | <proposed|dropped|closed by person|merged> | <file:line or area> | <one line> | <PR url or reason>`

The morning message:
```
<repo-name>, <date>: one PR
<PR link>
<What, in one line>. <Why it is safe, in one line>.
Checks: <commands> passed.
```

## When access is missing

Answer with one actionable line and nothing else from that night:

- Cannot read: "I cannot read <repo> from my computer (<exact error line>). Give my
  account read access, or tell me to run `gh auth login`, and I will send you a one-time code."
- Cannot push: "I prepared a clean-up for <repo> but cannot push (<exact error line>).
  Give my GitHub account write access, or tell me to run `gh auth login`; the change is
  saved in /home/box/work/code-audit/pending.patch."

Save the patch with `git format-patch -1 --stdout > /home/box/work/code-audit/pending.patch`.
If the same access line went out last night, send it once more only if something
changed; otherwise say "Still no push access to <repo>; I recommend pausing this routine
until it is fixed."

Never route around a refusal: no tokens pasted in chat, no searching files for
credentials, no other account, no fork the person did not choose, no `--no-verify`.
