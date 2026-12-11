#!/usr/bin/env bash
# Crea el tag anotado de una versión SOLO si los checks pasan y confirmas el checklist manual.
#   pnpm run release:tag 0.2.0 --invariantes-ok
# No hace push (lo haces tú): git push origin conduit-vX.Y.Z
set -euo pipefail
cd "$(dirname "$0")/../.."

[ "${1:-}" = "--" ] && shift  # pnpm puede reenviar un `--` literal
VERSION="${1:-}"; CONFIRM="${2:-}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.]+)?$ ]] || { echo "Uso: release:tag X.Y.Z --invariantes-ok"; exit 2; }
[ "$CONFIRM" = "--invariantes-ok" ] || { echo "Confirma haber pasado docs/release/CHECKLIST.md con --invariantes-ok"; exit 2; }
TAG="conduit-v$VERSION"
git rev-parse -q --verify "refs/tags/$TAG" >/dev/null && { echo "El tag $TAG ya existe"; exit 1; }

PKGV="$(node -p "require('./package.json').version")"
[ "$PKGV" = "$VERSION" ] || { echo "package.json dice $PKGV y el tag sería $VERSION: súbelo en un commit 'chore(release): $VERSION' antes de etiquetar"; exit 1; }
[ "$(git rev-parse HEAD)" = "$(git rev-parse '@{upstream}' 2>/dev/null || git rev-parse HEAD)" ] || echo "⚠ HEAD difiere de su upstream: etiqueta el commit que está en main"

bash scripts/release/check.sh

PREV="$(git describe --tags --abbrev=0 --match 'conduit-v*' 2>/dev/null || true)"
NOTES="$(git log ${PREV:+$PREV..}HEAD --no-merges --pretty='- %s (%h)')"
MIGS="$(git diff --relative --name-only ${PREV:+$PREV..}HEAD -- prisma/migrations | awk -F/ '{print $3}' | sort -u | grep -v lock.toml || true)"
git tag -a "$TAG" -m "Conduit $VERSION

Migraciones nuevas desde ${PREV:-el inicio}:
${MIGS:-(ninguna)}

Cambios:
$NOTES"
echo "Tag $TAG creado en $(git rev-parse --short HEAD). Siguiente: git push origin $TAG"
