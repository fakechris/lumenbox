---
name: Nightly code audit
description: Each night - one small, behaviour-neutral clean-up in the chosen repository, as one pull request, or one line saying nothing was worth changing.
schedule: "0 2 * * *"
timezone: {timezone}
deliver: {chat}
paused: true
allowed-tools: bash, read_file, write_file, edit_file, list_dir, NothingToSay
---

Repository: {repo}

Follow the skill "Nightly clean-up" from step 1 to the end: check access, update the
clone, read the audit log, pick at most one change, make it on a branch, run the
project's own checks, and open one pull request only if they pass.

Your answer is the message the person reads in the morning, and nothing else. It is one of:

- The PR message from the skill: the PR link, what changed, why it is safe, the checks
  that passed.
- One line: "Nothing worth changing in <repo> tonight." with the date and, if it helps,
  what you looked at.
- The checks failed: which check, its first real error line, and that no PR was opened.
- You cannot read or push the repository: the one actionable line from the skill's
  "When access is missing" section. Never an empty answer, never a PR you did not open.
