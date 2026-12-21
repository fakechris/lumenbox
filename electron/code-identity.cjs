const { spawnSync } = require("node:child_process");
const path = require("node:path");

/**
 * The code identity of the running bundle: whether it is the same in every build.
 *
 * macOS records a login item against the app's code identity. A certificate gives the bundle a
 * designated requirement that names the certificate, so the requirement is the same in every
 * build and the system updates one record — one row in Login Items. An ad-hoc signature has only
 * the cdhash of that exact build, so every update is a different app to the system and the list
 * grows by one row per version. `codesign -d -r-` prints the requirement and the difference is
 * visible in it: `certificate leaf = H"..."` against `cdhash H"..."`.
 */
function bundleIdentity(bundle, { run } = {}) {
  const read = run ?? ((command, args) => {
    const result = spawnSync(command, args, { encoding: "utf8", timeout: 30_000 });
    if (result.error) return "";
    return `${result.stdout ?? ""}${result.stderr ?? ""}`;
  });
  let requirement = "";
  try {
    requirement = /designated => (.+)/.exec(read("codesign", ["-d", "-r-", bundle]))?.[1]?.trim() ?? "";
  } catch {
    requirement = "";
  }
  if (requirement === "") return { stable: true, requirement, reason: "unknown" };
  return { stable: !/cdhash/.test(requirement), requirement, reason: /cdhash/.test(requirement) ? "cdhash" : "certificate" };
}

/** The .app bundle a binary belongs to: /Applications/LumenBox.app/Contents/MacOS/LumenBox. */
function bundleRoot(execPath) {
  const root = path.resolve(execPath, "..", "..", "..");
  return root.endsWith(".app") ? root : "";
}

/**
 * What to say when a registration just happened under an identity that changes with every build.
 * Nothing to say when the identity is stable: there is nothing for the person to do.
 */
function loginItemIdentityNotice(identity) {
  if (identity.stable) return undefined;
  return "this build is ad-hoc signed, so macOS records a new Login Items row for every build; " +
    "sign a local build with LUMENBOX_MAC_SIGNING=self-signed, or add LumenBox to Login Items once";
}

module.exports = { bundleIdentity, bundleRoot, loginItemIdentityNotice };
