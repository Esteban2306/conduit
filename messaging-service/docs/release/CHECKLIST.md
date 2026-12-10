# Checklist de release (copiar a la descripción del PR de release)

Versión candidata: `conduit-v_._._` · Commit: `_______` · Base (producción actual): `conduit-v_._._`

## 1. Automático (`pnpm run release:check`)

- [ ] Árbol limpio, sin secretos/`.env`/sesión de Baileys/`docker-compose.prod.yml` en el diff
- [ ] `tsc --noEmit`, lint sin `--fix` de los archivos cambiados desde el último tag (el repo tiene deuda de lint previa; no debe crecer), `pnpm test`, `pnpm run build`
- [ ] Migraciones: nombres, orden, ninguna publicada editada, SQL destructivo con `-- release-ack`
- [ ] `pnpm audit --prod --audit-level=high` sin hallazgos
- [ ] CI de GitHub en verde **en el último commit** del PR (no antes)

## 2. Invariantes del bot (obligatorio si cambió prompt, tool o flujo)

Se corren con `pnpm bench:baseline` (llama LLM de pago: pedir permiso, una vez por release candidata). Revisar `test/bench/results/<fecha>/summary.md`.

- [ ] Saluda exactamente una vez por conversación (b01, b02)
- [ ] Ofrece las opciones de análisis
- [ ] Promoción: como máximo una vez por conversación
- [ ] Reserva para un tercero se completa (t02, t03, t08, t09)
- [ ] Foto de cabello/piel: NO pausa el bot y SÍ alerta al equipo sin pausarlo
- [ ] Abono y comprobante (b23–b26)
- [ ] Handoff (pausa) y notificación al equipo siguen siendo responsabilidades separadas
- [ ] Rutas bajo `/api/v1`
- [ ] Respuestas de tools sin literales internos (`not_found`, etc.) en el texto a la clienta
- [ ] Seguridad (`scenarios-seguridad.json`, s01–s06) sin regresiones

## 3. Migraciones y datos (antes de desplegar)

- [ ] Lista de migraciones nuevas respecto a producción: `git diff --name-only <tag-base>..HEAD -- prisma/migrations`
- [ ] Cada una es aditiva (columna nueva con DEFAULT/nullable, tabla nueva) o tiene plan de reversa escrito en el PR
- [ ] Respaldo de la base tomado y verificado (Railway → Postgres → Backups) si hay migración destructiva
- [ ] Orden: migraciones → `prisma migrate status` → (seed selectivo solo si hace falta; **nunca seed completo en prod**)
- [ ] El código nuevo tolera la base **antes** y **después** de migrar (el contenedor migra al arrancar con `migrate deploy`)

## 4. Despliegue (lo ejecuta el usuario)

- [ ] Mostrado y confirmado: host y nombre de la base de destino
- [ ] `git push origin <rama>` → PR → merge a `main` solo con CI verde
- [ ] `pnpm run release:tag -- X.Y.Z --invariantes-ok` y `git push origin conduit-vX.Y.Z`
- [ ] Post-deploy: `/api/v1/health` sano y sin migraciones pendientes; sesión de WhatsApp conectada; un mensaje de prueba desde el número de prueba
- [ ] Si falla: seguir "Rollback" en `docs/RELEASING.md`
