#!/bin/sh
set -eu
printf 'Platform: '
uname -srmo
printf '\nLinux PATH only:\n'
PATH=/usr/bin:/bin
export PATH
for m0_tool in git python3 curl gpg tar sha256sum unshare bwrap socat; do
  if command -v "$m0_tool" >/dev/null 2>&1; then
    command -v "$m0_tool"
  else
    printf 'MISSING: %s\n' "$m0_tool"
  fi
done
printf '\nUser namespace probe:\n'
unshare --user --map-root-user /usr/bin/true
printf '\nPinned user-local toolchain:\n'
m0_bin="$HOME/.local/share/agentic-flow/m0/toolchain-22.23.5-2.1.332-0.172.0/bin"
for m0_tool in node npm claude codex; do
  if test -x "$m0_bin/$m0_tool"; then
    PATH="$m0_bin:/usr/bin:/bin" "$m0_bin/$m0_tool" --version
  else
    printf 'MISSING: %s\n' "$m0_tool"
  fi
done
