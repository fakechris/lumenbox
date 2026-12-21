import { requestedSecrets } from "./sandbox-secrets.ts";
import { handsBack } from "./autonomy-level.ts";
import type { ToolContext, ToolOutcome } from "./tools.ts";

// An offline assignment uses only the work volume and the conversation that commissioned it.
// A child Fork inherits its task binding. Do not let Tasks switch to another assignment.
const local = new Set(["read_file", "write_file", "edit_file", "list_dir", "DeliverFile", "Comments", "AskUser", "Fork", "FindMcpTool", "Jobs", "Tell", "SetTodos", "SetPlan"]);

export function offlineRefusal(name: string, input: Record<string, unknown>, context: Pick<ToolContext, "tasks" | "taskBinding" | "boxKind">): ToolOutcome | undefined {
  const task = context.taskBinding && context.tasks?.get(context.taskBinding.taskId);
  if (!task?.offline) return undefined;
  if (name === "DeliverFile" && input.task_id && input.task_id !== task.id)
    return { isError: true, outcome: "refused", text: "Deliver only to the admitted offline task." };
  if (name === "Tell" && Array.isArray(input.files) && input.files.length)
    return { isError: true, outcome: "refused", text: "Offline task. Register the download with DeliverFile instead of attaching files to a message." };
  if (local.has(name)) return undefined;
  if (name === "Tasks" && handsBack(name, input, task.id) && input.action !== "propose_close" && !input.assignee && !input.assignee_id) return undefined;
  if (name === "bash" && context.boxKind !== "host" && !input.network && !input.desktop && !requestedSecrets(input.secrets, input.secret_stdin).names.length) return undefined;
  return { isError: true, outcome: "refused", text: "Offline task. Use local files and the sandbox shell only. No external tools, credentials or network access." };
}

// The image supplies Python and libseccomp. Install the filter before interpreting ANY
// user code. Fail closed on missing dependencies, unknown syscalls or a failed load.
// Child processes inherit the filter, including background jobs and package managers.
const launcher = `import ctypes as c, os, sys
lib = c.CDLL("libseccomp.so.2")
lib.seccomp_init.restype = c.c_void_p
ctx = c.c_void_p(lib.seccomp_init(c.c_uint32(0x7fff0000)))
if not ctx: sys.exit("Cannot initialize offline execution")
for name in (b"socket", b"socketpair", b"connect", b"sendto", b"sendmsg", b"sendmmsg", b"io_uring_setup", b"io_uring_enter", b"io_uring_register"):
    nr = lib.seccomp_syscall_resolve_name(name)
    if nr == -1 or lib.seccomp_rule_add(ctx, 0x50001, nr, 0) != 0:
        sys.exit("Cannot restrict offline execution")
if lib.seccomp_load(ctx) != 0: sys.exit("Cannot activate offline execution")
os.closerange(3, 1048576)
os.execv("/bin/bash", ["bash", "--noprofile", "--norc", "-c", sys.argv[1], "bash", sys.argv[2]])`;

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

export function taskCommand(command: string, context: Pick<ToolContext, "tasks" | "taskBinding">, launch?: { offline?: boolean; stateDir?: string; cwdFile?: string; restore?: boolean }): string {
  if (!launch?.offline && !(context.taskBinding && context.tasks?.get(context.taskBinding.taskId)?.offline)) return command;
  const state = launch?.stateDir ? " LUMENBOX_ROUTINE_STATE=" + quote(launch.stateDir) : "";
  // boxd persists the outer shell's cwd. Pass back only a directory, never source
  // a script or restore variables from the confined process in the outer shell.
  // A restricted routine persists only pwd inside the filter. Never source saved exports.
  const directory = launch?.cwdFile ? `readonly __cwd_file=${quote(launch.cwdFile)}
mkdir -p -- "$LUMENBOX_ROUTINE_STATE" || exit 1
${launch.restore ? 'if IFS= read -r here 2>/dev/null < "$__cwd_file" && [[ "$here" == /* ]]; then builtin cd -- "$here" || exit 1; fi' : ""}
trap 'builtin pwd -P > "$__cwd_file"' EXIT
` : "";
  const script = `readonly __offline_dir="$1"; shift
if [[ -n "$__offline_dir" ]]; then trap 'builtin pwd -P > "$__offline_dir"' EXIT; fi
${directory}${command}`;
  return `__offline_run() {
  local marker next rc
  marker=$(/usr/bin/mktemp /tmp/lb-cwd.XXXXXXXX 2>/dev/null) || marker=""
  /usr/bin/env -i HOME="$HOME" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8${state} /usr/bin/python3 -IS -c ${quote(launcher)} ${quote(script)} "$marker"
  rc=$?
  if [[ -n "$marker" ]] && IFS= read -r next < "$marker" && [[ "$next" == /* ]]; then builtin cd -- "$next" || rc=1; fi
  if [[ -n "$marker" ]]; then /bin/rm -f -- "$marker"; fi
  return "$rc"
}
__offline_run`;
}
