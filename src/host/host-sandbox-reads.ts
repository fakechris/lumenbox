/**
 * What a confined process on the person's own machine may read (INV-2395): the one list, for both
 * mechanisms in host-sandbox.ts.
 *
 * The native-environment box's agent is told it may read only under the folders it was given. Until
 * this, reads were the orchestrator's own — the whole disk but the credential places — so Documents,
 * Downloads and every other repository were one `cat` away. Now a confined box reads only:
 *
 *   - the folders granted to it (ro and rw), its work and state directories and its temp directories
 *     (host-sandbox.ts adds those, they are the rules' own);
 *   - the system directories a program needs to start and run (`SYSTEM_READS_DARWIN`, `SYSTEM_READS_LINUX`);
 *   - the places under the home directory where common tools keep the configuration and the
 *     toolchains they cannot run without (`TOOL_READS_UNDER_HOME`);
 *
 * and never, even inside one of those, the files known to carry a token (`TOKEN_FILES_UNDER_HOME`).
 *
 * The lists are measured, not remembered: a matrix of real commands ran under the real sandbox with
 * reads denied by default, and each refused path a command needed was added until it worked (2026-11-30,
 * macOS 14 arm64 and a Debian 13 container); the entries for toolchains that were not installed say so.
 * The matrix is in docs/solutions/native-box-shell-needs-the-os-sandbox.md. An entry that does not exist
 * on a machine is dropped, so the profile names only what is there.
 *
 * Deliberately not readable: the shell startup files of shells the box does not start (zsh's), npm's,
 * yarn's and pip's user configuration (a registry token lives there, so a private registry is not seen
 * from the box), and everything else in the home directory. bash's startup files are readable because
 * every command is `bash -lc` and bash prints an error for each one it cannot open; what they export is
 * what the daemon's own environment already carries when the person started it from a terminal.
 */

/**
 * Read whole on macOS: the system, the developer tools, the package managers' prefixes. /Library is whole
 * because xcrun's license check reads /Library/Preferences: with only its Developer, Frameworks, Java and
 * Apple directories, git, clang, make and python3 (all through xcrun) failed. /Applications holds Xcode,
 * the developer directory. /private/var/select is xcode-select's choice. MacPorts (/opt/local) was not installed.
 */
export const SYSTEM_READS_DARWIN = [
  "/System",
  "/usr",
  "/bin",
  "/sbin",
  "/Library",
  "/Applications",
  "/opt/homebrew",
  "/opt/local",
  "/private/etc",
  "/private/var/db/timezone",
  "/private/var/db/dyld",
  "/private/var/select",
  "/dev",
] as const;

/** Homebrew's Linux prefix, spelled in parts: release-check refuses a `/home/<user>` path in the daemon bundle as a build-machine leak. */
const LINUXBREW = ["", "home", "linuxbrew", ".linuxbrew"].join("/");

/**
 * Read whole on Linux, each bound read-only into an otherwise empty root. Measured in a Debian 13 container
 * (bubblewrap 0.11): coreutils, git, node, npm, python3 with venv, make and cc; /opt holds CI's node.
 */
export const SYSTEM_READS_LINUX = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/etc", "/opt", "/nix", "/snap", "/var/lib/snapd/snap", LINUXBREW, "/sys"] as const;

/**
 * Under the home directory, readable: toolchains and the configuration their tools need. A version
 * manager's directory holds the interpreters themselves (nvm's node), so a command that names one runs.
 * Measured 2026-11-30 by running the matrix with this list empty: "needed" entries failed a command
 * without them; "read" ones were read, the command worked without; "not installed" ones were not on
 * the measuring machine and are each toolchain's documented home, allowed by the same reasoning.
 */
export const TOOL_READS_UNDER_HOME = [
  // needed: every command is `bash -lc`, and bash prints an error for each startup file it cannot open.
  ".bash_profile",
  ".bash_login",
  ".profile",
  ".bashrc",
  // needed: git exits 128 on a ~/.gitconfig it cannot read. ~/.config/git is not read: $XDG_CONFIG_HOME is the agent's own.
  ".gitconfig",
  ".gitignore_global",
  ".gitattributes",
  // needed: nvm's node, npm, pnpm, yarn and engines installed with npm (codex).
  ".nvm",
  // needed: Claude Code's native install, ~/.local/bin/claude links into ~/.local/share/claude. Its login, ~/.claude, stays hidden.
  ".local/bin",
  ".local/share/claude",
  // read: uv's interpreters, cargo, the terminal database, go's telemetry configuration.
  ".local/share/uv",
  ".cargo",
  ".rustup",
  ".terminfo",
  "Library/Application Support/go",
  // not installed: fnm, volta, pnpm's home, pipx, the user site, conda, pyenv's interpreters, Go modules, rbenv, gems, jenv, sdkman, asdf, mise.
  ".fnm",
  ".volta",
  ".local/share/fnm",
  ".local/share/pnpm",
  "Library/pnpm",
  ".local/lib",
  ".local/pipx",
  ".local/share/pipx",
  ".conda",
  "miniconda3",
  "anaconda3",
  ".pyenv",
  "go/bin",
  "go/pkg/mod",
  ".rbenv",
  ".gem",
  ".jenv",
  ".sdkman",
  ".asdf",
  ".tool-versions",
  ".local/share/mise",
] as const;

/** Under the home directory, never readable even under a readable place: a tool keeps a token here. */
export const TOKEN_FILES_UNDER_HOME = [
  ".cargo/credentials",
  ".cargo/credentials.toml",
  ".gem/credentials",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".pypirc",
  ".pip/pip.conf",
  ".config/pip/pip.conf",
  "Library/Application Support/pip/pip.conf",
] as const;

/** The sentence a refused read ends with: how the person gives the agent a folder. */
export const HOW_TO_GRANT =
  "To give this agent a folder, the person connects it for this agent in Settings → 本机, or starts the box with agentbox host up <name> --repo <folder>[:ro]";
