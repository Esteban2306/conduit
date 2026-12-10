#!/usr/bin/env bash
# Lint (sin --fix) solo de los .ts que cambiaron desde el último tag conduit-v*.
# El repo tiene deuda previa de lint: este "trinquete" impide que crezca sin bloquear todo.
set -uo pipefail
cd "$(dirname "$0")/../.."
BASE="${BASE:-$(git describe --tags --abbrev=0 --match 'conduit-v*' 2>/dev/null || true)}"
FILES="$(git diff --relative --name-only --diff-filter=AM ${BASE:+$BASE..}HEAD -- 'src/**/*.ts' 'test/**/*.ts')"
if [ -z "$FILES" ]; then echo "Sin .ts cambiados desde ${BASE:-el inicio}."; exit 0; fi
echo "Lint de $(echo "$FILES" | wc -l | tr -d ' ') archivos cambiados desde ${BASE:-el inicio}"
echo "$FILES" | xargs pnpm exec eslint
