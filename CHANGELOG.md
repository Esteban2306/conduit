# Changelog

Formato: una sección por tag `conduit-vX.Y.Z`. Proceso en `messaging-service/docs/RELEASING.md`.

## Sin publicar

- Sistema de versionado y checklist de release (`release:check`, `release:tag`, CI).

## 0.1.0 — línea base estable (producción)

Commit `226da7d` (PR #18). Primera versión etiquetada; corresponde a lo desplegado en Railway.

- Baileys 7.0.2 (libsignal 6.0.1) y avisos de sesión/recuperación de WhatsApp más rápidos y sin falsos positivos.
- Hotfix 405: se usa la versión vigente de WhatsApp Web y nunca se purga una sesión emparejada.
- Bot: confirmaciones sin repetir, "sí, muévela" y similares cuentan como confirmación, pulido de formato por burbujas.
- Dockerfile: copia `pnpm-workspace.yaml` antes de instalar con `--frozen-lockfile`.
- 74 migraciones de Prisma (la última: `20261204000000_tool_effect_confirmation`).
