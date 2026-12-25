---
module: docker/box
tags: [sudo, permissions, pam, workspace]
problem_type: runtime-error
found: 2026-12-24, INV-3571
---
# A file replaced through sudo cannot be written again

**Symptom.** Pausing a routine, editing a skill or saving a file fails with `EACCES`. The file's text is right and a restart does not help. A skill can also vanish from the list.

**Cause.** Root wrote a temporary file and renamed it over the original. The new file is root's: 0644 when the shell made it, 0600 when `mktemp` or Python's `tempfile` did. `sudo sed -i` and `sudo tee` keep the owner.

**Fix.** `docker/box/box-own`, run when a sudo session ends, when the daemon is refused a write, and by a sweep. The session hook alone is not enough: a `sudo` killed with SIGKILL never closes its session, and a process it left in the background writes later. `pam_exec` needs `seteuid`, or the hook runs as the caller.

**Verify.** `bash scripts/box-owners-check.sh <image>`.
