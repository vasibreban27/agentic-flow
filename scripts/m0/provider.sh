#!/bin/sh
# Interactive login/help wrapper for this dedicated M0 environment only.
set -eu
umask 077
m0_base="$HOME/.local/share/agentic-flow/m0"
m0_bin="$m0_base/toolchain-22.23.5-2.1.332-0.172.0/bin"
m0_provider=${1:?Choose claude or codex}
shift
case "$m0_provider" in
  claude) m0_variable=CLAUDE_CONFIG_DIR ;;
  codex) m0_variable=CODEX_HOME ;;
  *) printf 'Unknown provider\n' >&2; exit 2 ;;
esac
mkdir -p "$m0_base/auth/$m0_provider"
exec /usr/bin/env "PATH=$m0_bin:/usr/bin:/bin" \
  "$m0_variable=$m0_base/auth/$m0_provider" \
  DISABLE_UPDATES=1 DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
  "$m0_bin/$m0_provider" "$@"
