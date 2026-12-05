# /etc/profile.d/lumenbox-tools.sh — what an agent installs stays on PATH in a login shell.
#
# The places themselves are the image's ENV (Dockerfile, "what an agent installs"): npm's global
# prefix and uv's tool bin directory, both on the work volume. Debian's /etc/profile resets PATH for
# every login shell — and boxd runs every command in one (`bash -lc`) — so the two bin directories
# the ENV appended are put back here, after the image's own, from the same variables.
for lumenbox_bin in "${npm_config_prefix:+$npm_config_prefix/bin}" "${UV_TOOL_BIN_DIR:-}"; do
  case "${lumenbox_bin}" in
    "") ;;
    *) case ":${PATH}:" in *":${lumenbox_bin}:"*) ;; *) PATH="${PATH}:${lumenbox_bin}" ;; esac ;;
  esac
done
unset lumenbox_bin
export PATH
