import { DockerError } from "./docker-error.ts";

/**
 * A machine that has never built the box still has to be able to start one.
 *
 * Present locally: use it, so a checkout's own build is what `box up` runs. Absent: pull the
 * versioned tag from Docker Hub, or from whatever mirror the config names.
 *
 * Present but made for another platform than this Docker server runs: it cannot start here, and
 * the registry's tag usually has the right one — a release run on this machine leaves a
 * single-platform tag of the published name behind, and the name then reads as "already here". So
 * it is pulled again, for this server's platform; the local image stays until that has worked, and
 * when it has not, the error says both things. The platform is probed by `mismatch`, which names
 * the problem or says nothing (INV-2896).
 *
 * The pull is the one long, silent step of a first run, so it says the size and the wait
 * before the progress lines start — "is it stuck?" is the reasonable reading of a quiet
 * minute otherwise. And a failed pull says which of the two failures it was: a registry
 * that answered *no such image* (a release that raced its image, a mistyped mirror) wants
 * "update the app or fix the setting", while a registry that never answered — the common
 * case behind a network where Docker Hub needs a mirror — wants the mirror. Both still
 * name `box build` last, for the reader who has a checkout; for an app user it is no
 * way out at all and no longer leads (INV-856).
 */
export async function ensureLocalImage(
  image: string,
  probe: { exists(): Promise<boolean>; pull(): Promise<void>; mismatch?(): Promise<string | undefined> },
  onOutput?: (line: string) => void,
): Promise<void> {
  const present = await probe.exists();
  const wrongPlatform = present ? await probe.mismatch?.() : undefined;
  if (present && wrongPlatform === undefined) return;
  onOutput?.(
    present
      ? `image ${image} is on this machine, but made for another platform than this Docker server runs; pulling the one for this platform`
      : `image ${image} is not on this machine; pulling it. Docker reuses cached layers. A first download may take a few minutes`,
  );
  try {
    await probe.pull();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (wrongPlatform !== undefined) throw new DockerError(`${wrongPlatform} Pulling it again for this platform failed: ${detail}`);
    // A registry that has the tag but not this platform is neither "no such image" nor "no answer".
    if (/no matching manifest|does not provide the specified platform/i.test(detail)) {
      throw new DockerError(
        `Could not pull ${image}: the registry has this tag, but no image for this Docker server's platform. ` +
          "Update the app to a release that publishes it, or check the image override in Settings → Boxes. " +
          `From a checkout, \`agentbox box build\` builds the same image locally. ${detail}`,
      );
    }
    if (/manifest unknown|not found|no such|denied|unauthorized/i.test(detail)) {
      throw new DockerError(
        `Could not pull ${image}: the registry answered, but has no such image or tag. ` +
          "If this app was just released, its image may not be published yet — update the app, " +
          "or check the image override in Settings → Boxes. From a checkout, `agentbox box build` " +
          `builds the same image locally. ${detail}`,
      );
    }
    throw new DockerError(
      `Could not pull ${image}: the registry did not answer. Check the network, and if Docker ` +
        "Hub is unreachable from your network, point Settings → Boxes at a mirror (or configure " +
        "docker's registry-mirrors). From a checkout, `agentbox box build` builds the same image " +
        `locally. ${detail}`,
    );
  }
}
