---
module: boxd shell-service
tags: [secrets, session, environment, INV-2496]
problem_type: runtime-error
found: 2026-11-30, INV-2496
---
# A variable given to one command is saved into the session shell's state unless it is unset first

**Symptom.** A value passed in `/exec`'s `env` for one command (a granted secret) is still set in the next command of the same session, and is written in clear to `/tmp/boxd-session-<key>.vars`.

**Cause.** A session shell saves its state with `export -p` in an EXIT trap (`wrapForSession`). A variable in the process environment is exported, so `export -p` writes it like any `export` the agent typed, and the next call sources it back. Filtering the saved lines with `grep -v '^declare -x NAME='` is not enough: a value with a newline (a PEM key) spans several lines and the rest of it stays. Restoring the saved file *after* the command's variable is set also lets a stale export of the same name replace it.

**Fix.** The script names the request's variables only, never their values: it copies each into a shell variable before the saved state is sourced, exports it again after, and `unset -v`s the names in the save function before `export -p`. Values travel only in the spawned process's environment (and on stdin with `stdin_env`), never in the script text, which other processes in the box can read in `/proc/<pid>/cmdline`.

**Verify.** `shell-service.test.ts` — "a secret given to one command reaches it, on stdin too, and neither the session file nor a job's record keeps it": the next command has no value, the session's other exports survive, no file under `/tmp/boxd-session-*` or the jobs directory holds it. Removing the `unset -v` makes it fail.
