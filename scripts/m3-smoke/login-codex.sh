#!/bin/sh
# Interactive login only; credentials stay in the dedicated Codex profile.
set -eu
bin="$HOME/.local/share/agentic-flow/m0/toolchain-22.23.5-2.1.332-0.172.0/bin"
profile="$HOME/.local/share/agentic-flow/m3-smoke/auth/codex"
mkdir -p "$profile"
exec /usr/bin/env "PATH=$bin:/usr/bin:/bin" "CODEX_HOME=$profile" "$bin/codex" login --device-auth
