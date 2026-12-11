#!/usr/bin/env bash
# Puerta de calidad para versionar/desplegar Conduit. Se detiene en el primer fallo.
#   pnpm run release:check                  # contra la última versión etiquetada
#   BASE=conduit-v0.1.0 pnpm run release:check
#   SKIP_AUDIT=1 pnpm run release:check     # sin red (omite pnpm audit)
# No usa base de datos ni APIs de LLM/WhatsApp, y no lee .env.
set -uo pipefail
cd "$(dirname "$0")/../.."   # messaging-service/

BASE="${BASE:-$(git describe --tags --abbrev=0 --match 'conduit-v*' 2>/dev/null || true)}"
FAILED=()
step() { printf '\n\033[1m▶ %s\033[0m\n' "$1"; }
run() { # run <nombre> <comando...>
  local name="$1"; shift
  step "$name"
  if "$@"; then echo "  ✔ $name"; else echo "  ✘ $name"; FAILED+=("$name"); fi
}

echo "Commit : $(git rev-parse --short HEAD) ($(git rev-parse --abbrev-ref HEAD))"
echo "Base   : ${BASE:-<sin tag previo>}"

step "Árbol de trabajo"
if [ -n "$(git status --porcelain --untracked-files=no -- . ':!*.DS_Store')" ]; then
  echo "  ✘ hay cambios sin commitear (archivos sin seguir no cuentan) en messaging-service/ (versiona solo lo commiteado)"
  git status --short --untracked-files=no -- . ':!*.DS_Store' | head -10
  FAILED+=("árbol limpio")
else echo "  ✔ limpio"; fi

secrets_scan() {
  # Repo PÚBLICO: ningún .env, llaves ni sesión de Baileys en lo que cambió desde la base.
  local range="${BASE:+$BASE..}HEAD" bad=0
  if git diff --name-only $range 2>/dev/null | grep -E '(^|/)\.env(\.|$)|baileys_session/|docker-compose\.prod\.yml|\.pem$|\.key$'; then bad=1; fi
  # Las URLs con clave que apuntan a loopback (127.0.0.1/localhost) son de servicios desechables de CI, no secretos.
  if git diff $range -U0 2>/dev/null | grep -E '^\+' | grep -vE 'postgres(ql)?://[^ ]+:[^ @]+@(127\.0\.0\.1|localhost)[:/]' | grep -E 'sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|re_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY|postgres(ql)?://[^ ]+:[^ @]+@'; then bad=1; fi
  return $bad
}
run "Sin secretos ni archivos sensibles en el diff" secrets_scan
run "Typecheck" pnpm exec tsc --noEmit
run "Lint completo (sin --fix, 0 warnings)" pnpm run lint:ci
run "Pruebas unitarias" pnpm test
run "Build" pnpm run build
run "Migraciones" node scripts/release/lint-migrations.mjs ${BASE:+--since "$BASE"}
if [ -z "${SKIP_AUDIT:-}" ]; then
  run "Vulnerabilidades de dependencias (high+, prod)" pnpm audit --prod --audit-level=high
else step "pnpm audit"; echo "  ⚠ omitido (SKIP_AUDIT=1)"; fi

echo
if [ ${#FAILED[@]} -gt 0 ]; then
  printf '\033[31mNO APTO PARA RELEASE.\033[0m Fallaron:\n'; printf '  - %s\n' "${FAILED[@]}"; exit 1
fi
printf '\033[32mChecks automáticos OK.\033[0m Faltan los manuales: docs/release/CHECKLIST.md (invariantes del bot, migraciones, deploy).\n'
