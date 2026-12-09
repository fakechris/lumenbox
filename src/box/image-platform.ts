import type { DockerRunner } from "./box-network.ts";

export function imagePlatformProblem(image: string, imagePlatform: string, serverPlatform: string): string | undefined {
  const actual = imagePlatform.trim();
  const host = serverPlatform.trim();
  if (!actual || !host || actual === host) return undefined;
  return `Cannot start image ${image}: its platform is ${actual}, but the Docker server platform is ${host}. ` +
    `If the registry publishes ${host} for it, \`docker pull --platform ${host} ${image}\` fetches the matching image. ` +
    "From a checkout, build a local image with `npm run build:image` (requires the Go toolchain), " +
    "then run `agentbox box up --recreate`; or use a release image that publishes this platform.";
}

/** The platform of a local image and of the Docker server as `os/arch`; an empty string for whichever could not be read. */
async function inspectPlatforms(run: DockerRunner, image: string): Promise<{ image: string; server: string }> {
  const [actual, host] = await Promise.all([
    run(["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", image], 20_000).catch(() => ""),
    run(["version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"], 20_000).catch(() => ""),
  ]);
  return { image: actual.trim(), server: host.trim() };
}

export async function inspectImagePlatformProblem(run: DockerRunner, image: string): Promise<string | undefined> {
  const platforms = await inspectPlatforms(run, image);
  return imagePlatformProblem(image, platforms.image, platforms.server);
}

/**
 * The platform a pull should ask for: the one this Docker server runs. A tag published for several
 * platforms then cannot hand back another one, whether a `DOCKER_DEFAULT_PLATFORM` names it or an
 * earlier local tag of the same name did. Undefined when the server did not say: a plain pull then.
 */
export async function serverPlatform(run: DockerRunner): Promise<string | undefined> {
  const host = (await run(["version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"], 20_000).catch(() => "")).trim();
  return host === "" ? undefined : host;
}
