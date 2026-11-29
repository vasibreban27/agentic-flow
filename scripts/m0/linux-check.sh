#!/bin/sh
set -eu
test "${1:-}" = --approve-installation || { printf 'Explicit installation approval required\n' >&2; exit 2; }
umask 077
m0_source=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
m0_base="$HOME/.local/share/agentic-flow/m0"
m0_check=$(mktemp -d "$m0_base/check-XXXXXX")
PATH="$m0_base/toolchain-22.23.5-2.1.332-0.172.0/bin:/usr/bin:/bin"
export PATH
# Explicit source allowlist; never copy .git, credentials, .flow or Windows dependencies.
tar -C "$m0_source" --exclude=__pycache__ -cf - \
  package.json package-lock.json tsconfig.json tsconfig.build.json eslint.config.js \
  .npmrc .gitattributes .gitignore AGENTS.md README.md src tests scripts schemas docs .github \
  | tar -C "$m0_check" -xf -
cd "$m0_check"
printf 'Linux test copy: %s\n' "$m0_check"
touch "$m0_check/empty-user.npmrc" "$m0_check/empty-global.npmrc"
npm ci --ignore-scripts --no-audit --no-fund --userconfig="$m0_check/empty-user.npmrc" --globalconfig="$m0_check/empty-global.npmrc"
npm run check
npm run schemas
