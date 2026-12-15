import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isLoopbackPeer } from "../egress/loopback.ts";
import { BOXD_PORT } from "../protocol/index.ts";
import { networkNameFor } from "./box-network.ts";
import type { PersonalBoxRecord } from "../host/personal-boxes.ts";

const execute = promisify(execFile);

// Project only the fields used below. In particular never read the daemon token or the rest of Config.Env.
const FORMAT = `{"id":{{json .Id}},"name":{{json .Name}},"started":{{json .State.StartedAt}},"state":{{json .State.Status}},
"image":{{json .Config.Image}},"ports":{{json .NetworkSettings.Ports}},"networks":{{json .NetworkSettings.Networks}},
"env":[{{range .Config.Env}}{{json (index (split . "=") 0)}},{{end}}""],
"mounts":{{json .Mounts}},"privileged":{{json .HostConfig.Privileged}},"cap":{{json .HostConfig.CapAdd}},
"pid":{{json .HostConfig.PidMode}},"ipc":{{json .HostConfig.IpcMode}},"uts":{{json .HostConfig.UTSMode}},
"devices":{{json .HostConfig.Devices}},"security":{{json .HostConfig.SecurityOpt}}}`;

async function inspect(args: string[]): Promise<string> {
  return (await execute("docker", args, { timeout: 5000 })).stdout.trim();
}

/** A Docker personal box publishes boxd itself, on its own bridge, with exactly two named local volumes. */
export async function personalDockerInstance(
  record: PersonalBoxRecord, endpoint: string, read: (args: string[]) => Promise<string> = inspect,
): Promise<string | undefined> {
  const name = record.name;
  const network = networkNameFor(name);
  const container = async () => JSON.parse(await read(["container", "inspect", "--format", FORMAT, name]));
  const box = await container();
  if (box.name !== "/" + name || !record.image || box.image !== record.image || box.state !== "running" ||
      !box.started || !box.id || box.privileged !== false || box.pid !== "" || box.uts !== "" || box.ipc !== "private" ||
      box.cap?.length || box.devices?.length || box.security?.length ||
      !Array.isArray(box.env) || box.env.includes("AGENTBOX_HOST_ENABLED") || box.env.includes("AGENTBOX_UI_TOKEN")) return;
  const port = box.ports[`${BOXD_PORT}/tcp`];
  if (port?.length !== 1 || !isLoopbackPeer(port[0].HostIp) || endpoint !== `http://${port[0].HostIp}:${port[0].HostPort}` ||
      Object.values(box.ports).filter(Boolean).length !== 1 || Object.keys(box.networks).length !== 1 ||
      !box.networks[network]?.NetworkID || !Array.isArray(box.mounts) || box.mounts.length !== 2) return;
  for (const [suffix, path] of [["work", "/home/box/work"], ["config", "/home/box/.config"]]) {
    if (!box.mounts.some((mount: Record<string, unknown>) => mount.Type === "volume" &&
        mount.Destination === path && mount.Name === `${name}-${suffix}` && mount.RW === true)) return;
  }
  const [volumes, consumers, peers] = await Promise.all([
    read(["volume", "inspect", "--format", "{{.Driver}} {{len .Options}}", name + "-work", name + "-config"]),
    read(["ps", "--no-trunc", "--quiet", "--filter", "volume=" + name + "-work", "--filter", "volume=" + name + "-config"]),
    read(["network", "inspect", "--format", "{{.Driver}} {{range $id, $_ := .Containers}}{{$id}} {{end}}", box.networks[network].NetworkID]),
  ]);
  if (volumes !== "local 0\nlocal 0" || consumers !== box.id || peers !== "bridge " + box.id) return;
  // Bracket the inventory with the same running container, including its published address and start time.
  if (JSON.stringify(await container()) !== JSON.stringify(box)) return;
  return JSON.stringify(["docker", box.id, box.started]);
}
