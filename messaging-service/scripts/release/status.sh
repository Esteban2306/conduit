#!/usr/bin/env bash
# "¿Dónde estamos parados?": versión del código, último tag, qué hay encima y qué bump toca.
#   pnpm run release:status
# Solo lee git; no usa red, base de datos ni .env.
set -uo pipefail
cd "$(dirname "$0")/../.."

TAG="$(git describe --tags --abbrev=0 --match 'conduit-v*' 2>/dev/null || true)"
TAGV="${TAG#conduit-v}"
PKGV="$(node -p "require('./package.json').version")"
COMMITS="$(git log ${TAG:+$TAG..}HEAD --no-merges --format='%s')"
N="$(printf '%s' "$COMMITS" | grep -c . || true)"
MIGS="$(git diff --relative --name-only --diff-filter=A ${TAG:+$TAG..}HEAD -- prisma/migrations | grep -c migration.sql || true)"

# Nivel de bump según commits convencionales (ver docs/RELEASING.md).
LEVEL=none
if printf '%s\n' "$COMMITS" | grep -qE '^(fix|perf|revert)(\(|:|!)'; then LEVEL=patch; fi
if printf '%s\n' "$COMMITS" | grep -qE '^feat(\(|:)' || [ "$MIGS" -gt 0 ]; then LEVEL=minor; fi
BREAKING=0
if printf '%s\n' "$COMMITS" | grep -qE '^[a-z]+(\([^)]*\))?!:' || git log ${TAG:+$TAG..}HEAD --format=%B | grep -q '^BREAKING CHANGE'; then BREAKING=1; fi

IFS=. read -r MA MI PA <<<"${TAGV:-0.0.0}"
if [ "$BREAKING" = 1 ]; then
  if [ "$MA" -ge 1 ]; then NEXT="$((MA + 1)).0.0"; LEVEL=major; else NEXT="$MA.$((MI + 1)).0"; LEVEL="minor (cambio incompatible, pre-1.0)"; fi
elif [ "$LEVEL" = minor ]; then NEXT="$MA.$((MI + 1)).0"
elif [ "$LEVEL" = patch ]; then NEXT="$MA.$MI.$((PA + 1))"
else NEXT="$TAGV"; fi

echo "Commit actual        : $(git rev-parse --short HEAD) ($(git rev-parse --abbrev-ref HEAD))"
echo "Último tag           : ${TAG:-<ninguno>}"
echo "package.json         : $PKGV"
echo "Commits desde el tag : $N   (migraciones nuevas: $MIGS)"
echo "Bump sugerido        : $LEVEL → ${NEXT:-?}"
echo
if [ "$LEVEL" = none ]; then
  echo "✔ Sin cambios que versionar: producción verificada = $TAG."
else
  echo "▲ Hay cambios sin versión. Para publicarlos:"
  echo "  1) bump de package.json a $NEXT y CHANGELOG, en un commit 'chore(release): $NEXT'"
  echo "  2) pnpm run release:check  →  PR  →  merge con CI verde"
  echo "  3) pnpm run release:tag -- $NEXT --invariantes-ok"
fi
[ "$PKGV" != "$TAGV" ] && [ "$LEVEL" = none ] && echo "⚠ package.json ($PKGV) no coincide con el tag ($TAGV)."
exit 0
