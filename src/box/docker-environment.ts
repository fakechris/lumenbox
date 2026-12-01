import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * What this machine's Docker situation actually is, in a shape a person can act on.
 *
 * A boolean "docker available" folds together the two ways a fresh machine fails, and they
 * want opposite first steps: no `docker` command means *install* Docker Desktop or
 * OrbStack; a command whose engine does not answer means *start* it. A new user pressing
 * *Start the box* on a machine with neither got one error naming `docker version`, which
 * is the product handing them a terminal (INV-855).
 */
export type DockerEnvironmentState =
  | { state: "no-binary"; detail: string }
  | { state: "no-engine"; detail: string }
  | { state: "ok"; detail: string };

export async function dockerEnvironment(timeoutMs = 15_000): Promise<DockerEnvironmentState> {
  try {
    const { stdout } = await execFileAsync("docker", ["version", "--format", "{{.Server.Version}}"], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
    return { state: "ok", detail: `engine ${stdout.trim()}` };
  } catch (error) {
    const failure = error as { code?: string; stderr?: string; message?: string };
    if (failure.code === "ENOENT") {
      return { state: "no-binary", detail: "the docker command is not on PATH" };
    }
    const detail = String(failure.stderr ?? failure.message ?? "")
      .trim()
      .replace(/\n[\s\S]*$/, "");
    return { state: "no-engine", detail: detail || "the docker engine did not answer" };
  }
}
