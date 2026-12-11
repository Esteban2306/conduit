# Versionado y releases de Conduit

Objetivo: producción siempre corre una versión **etiquetada y verificada**; el desarrollo avanza en ramas sin tocarla.

## Esquema

- Versión = tag anotado **`conduit-vX.Y.Z`** (semver) sobre un commit de `main`. `X` rompe contrato (API/eventos/esquema incompatible), `Y` funcionalidad, `Z` correcciones.
- El tag lleva en su mensaje las migraciones nuevas y los commits desde la versión anterior (`git show conduit-vX.Y.Z`).
- **`conduit-v0.1.0`** = línea base estable: commit `226da7d` (PR #18, Baileys 7.0.2, hotfix 405 incluido, 74 migraciones). Es lo que corría en Railway al crear el sistema.
- Producción solo despliega `main`. `main` solo recibe PRs con CI verde. El último tag marca lo que está verificado; si `main` va por delante del tag, lo extra **no** está verificado.

## Flujo

1. Desarrolla en una rama (`feat/…`, `fix/…`, `chore/…`) con commits convencionales.
1b. `pnpm run release:status`: dónde estás parado y qué bump toca.
2. Antes de abrir el PR: `pnpm run release:check` (automático, ver `scripts/release/check.sh`).
3. Pega `docs/release/CHECKLIST.md` en el PR y completa las secciones 2–3 (invariantes del bot, migraciones).
4. Tú haces `git push origin <rama>` y abres el PR. Merge solo con CI en verde en el último commit.
5. Tras el merge, en `main` actualizado: `pnpm run release:tag -- X.Y.Z --invariantes-ok` y `git push origin conduit-vX.Y.Z`. Al llegar el tag, `.github/workflows/release.yml` verifica que coincida con `package.json` y publica el GitHub Release con la sección del CHANGELOG (falla si no existe). No despliega.
6. Actualiza `CHANGELOG.md` (sección de la versión y fecha).

## Regla de versión (cuándo sube y cuánto)

La versión se decide por los commits convencionales desde el último tag. `pnpm run release:status` lo calcula y dice dónde estás parado.

| Cambio desde el último tag | Bump |
|---|---|
| `feat!`, `BREAKING CHANGE`, API/evento/esquema incompatible | major (pre-1.0: minor) |
| `feat`, o **cualquier migración nueva**, o cambio de prompt/tool/flujo del bot | minor |
| `fix`, `perf`, `fix(deps)`, cualquier cambio que altere el runtime | patch |
| Solo `docs`, `ci`, `test`, `chore`, `refactor` sin cambio de comportamiento | sin bump (se acumula hasta el próximo) |

Reglas fijas:

1. **Todo lo que llega a producción lleva versión.** Si `release:status` sugiere bump, no se despliega a `main` sin él.
2. `package.json` `version` = última versión etiquetada = lo que corre. Se sube en un commit `chore(release): X.Y.Z` (con su entrada en `CHANGELOG.md`) **antes** de etiquetar; `release:tag` se niega si no coinciden.
3. Un PR mezcla a lo más un nivel de riesgo: no metas un `feat` del bot junto a un parche urgente.
4. Producción imprime `Conduit vX.Y.Z · commit <sha>` en el log de arranque (Railway → Logs). Si ese commit no es el del tag, producción no está en una versión verificada.
5. El hotfix de emergencia es patch, pasa por `release:check` igual, y se documenta en el changelog.

## Reglas de migraciones

- Nunca edites una migración ya publicada: crea una nueva (`lint-migrations` lo detecta).
- Prefiere cambios **aditivos**. Para quitar o renombrar: expand → desplegar código que ya no lo usa → contract en otra versión.
- SQL destructivo exige `-- release-ack: destructive <motivo y plan de reversa>` en el propio archivo y respaldo previo.
- El contenedor ejecuta `prisma migrate deploy` al arrancar: **desplegar = migrar**. Por eso el código debe funcionar con el esquema anterior y el nuevo.

## Rollback

- **Código:** en Railway, redeploy del deployment anterior (o del commit del tag previo: `git show conduit-vX.Y.Z --stat` para identificarlo). Es lo rápido y seguro.
- **Migraciones:** Prisma no revierte. Si la migración era aditiva, el código anterior sigue funcionando con la base nueva (por eso la regla de arriba). Si era destructiva, restaurar el respaldo tomado antes del deploy.
- **WhatsApp:** nunca borres `baileys_session/`; un rollback no debe tocarla.

## Qué no cubre el automático

Los invariantes del bot dependen de LLM de pago (`pnpm bench:baseline`) y se verifican a mano con la sección 2 del checklist. Un release sin esa sección completada solo es válido si no cambió prompt, tool ni flujo.
