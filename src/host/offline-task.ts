import { handsBack } from "./autonomy-level.ts";
import type { ToolContext, ToolOutcome } from "./tools.ts";

// An offline assignment uses only the work volume and the conversation that commissioned it.
// A child Fork inherits its task binding. Do not let Tasks switch to another assignment.
const local = new Set(["read_file", "write_file", "edit_file", "list_dir", "DeliverFile", "AskUser", "Fork", "FindMcpTool", "Jobs", "Tell", "SetTodos", "SetPlan"]);

export function offlineRefusal(name: string, input: Record<string, unknown>, context: ToolContext): ToolOutcome | undefined {
  const task = context.taskBinding && context.tasks?.get(context.taskBinding.taskId);
  if (!task?.offline) return undefined;
  if (name === "DeliverFile" && input.task_id && input.task_id !== task.id)
    return { isError: true, outcome: "refused", text: "Deliver only to the admitted offline task." };
  if (local.has(name)) return undefined;
  if (name === "Tasks" && handsBack(name, input, task.id) && input.action !== "propose_close" && !input.assignee && !input.assignee_id) return undefined;
  if (name === "bash" && context.boxKind !== "host" && !input.desktop && !input.secrets && !input.secret_stdin) return undefined;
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
os.execv("/bin/bash", ["bash", "--noprofile", "--norc", "-c", sys.argv[1]])`;

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

export function taskCommand(command: string, context: Pick<ToolContext, "tasks" | "taskBinding">): string {
  if (!context.taskBinding || !context.tasks?.get(context.taskBinding.taskId)?.offline) return command;
  return `/usr/bin/env -i HOME="$HOME" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 /usr/bin/python3 -IS -c ${quote(launcher)} ${quote(command)}`;
}
