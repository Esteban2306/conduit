# Runbook C0 · Red de seguridad

Objetivo: poder deshacer antes de tocar colas, esquema o datos reales.
Este documento es público: **no pegues aquí** claves, URLs de base, teléfonos ni nombres de clientes.

## Estado (11-dic-2026)

| Punto | Estado |
|---|---|
| C0.1 Clave `INTEGRATION_ENCRYPTION_KEY` | Hecho (11-dic-2026): formato válido (64 hex) y copia guardada fuera de Railway, con la huella verificada (§1). |
| C0.2 Respaldo y restauración de BD | Hecho (11-dic-2026): `pg_dump` de la base `conduit` restaurado en una base copia (PostgreSQL 18); `migrate status` al día y conteos idénticos a producción (§3). Railway sigue **sin plan Pro**: sin backups programados ni PITR; el respaldo es manual (§2). |
| C0.3 Id del tenant de producción | Verificado (solo lectura): un único tenant activo, id UUID (no `"default"`), sin filas huérfanas en `Conversation` ni `Message`. `DEFAULT_TENANT_ID` del servicio **no coincide** con ningún `Tenant.id`: revisar antes de C3.2 (§4). |
| C0.4 CI mínimo | Hecho: `.github/workflows/ci.yml` (tsc, lint:ci, unit, build, migraciones, audit, gitleaks, Docker, integración). |
| C0.5 `ANTHROPIC_CACHE_TTL` | Verificado en producción: `1h`. |

## 1. Clave de cifrado de sesiones (C0.1)

- Variable: `INTEGRATION_ENCRYPTION_KEY` (64 hex = 32 bytes, AES-256-GCM, sin derivación). Validada en `src/config/index.ts`.
- Cifra la tabla `WhatsAppSession` y los secretos de integraciones.
- Si falta o cambia: la conexión pasa a `ERROR` con alerta inmediata (`SessionDecryptError`); no se borra nada ni se crea sesión nueva. Restaurar la clave original lo recupera.
- No hay rotación automatizada: **no cambiar la clave** sin un plan de recifrado.

Respaldo (lo hace el usuario):
1. Guarda el valor en un gestor de contraseñas, **fuera de Railway** y fuera del repo, con una nota de qué es.
2. Verifica que la copia coincide sin exponer la clave, comparando la huella:
   ```bash
   railway variables --kv | grep '^INTEGRATION_ENCRYPTION_KEY=' | cut -d= -f2 | tr -d '\n' | shasum -a 256 | cut -c1-8
   ```
   Antes, confirma con `railway status` que el proyecto y el entorno enlazados son producción.
   Anota esos 8 caracteres en la nota del gestor; repite el comando sobre la copia guardada y comprueba que coinciden. La huella no permite recuperar la clave.
3. Un respaldo de la BD sin esta clave no sirve para las sesiones de WhatsApp: se guardan por separado, pero ambos deben existir.

## 2. Respaldo de la base (C0.2)

Situación: sin Pro, Railway no crea backups nuevos. Hasta decidir si se contrata Pro, el respaldo es un `pg_dump` manual hecho por el usuario.

- Los dumps contienen datos de clientes. Guárdalos **fuera del repo** (p. ej. `~/Backups/conduit/`). Están en `.gitignore` (`*.dump`, `*.sql.gz`) como segunda barrera.
- Usa la URL **pública** del Postgres de Railway, leída de la variable, sin pegarla en chat ni en archivos.
- **La instancia Postgres de Railway contiene varias bases.** `DATABASE_PUBLIC_URL` del servicio Postgres termina en la base por defecto (`railway`), que **no** es la de Conduit: sus tablas de Conduit existen pero están vacías. Conduit usa la base `conduit` (la que indica el `DATABASE_URL` del servicio `conduit`); el backend del spa usa otra base distinta. Hay que sustituir el nombre de la base al final de la URL. Verifica siempre qué base usa cada servicio (solo host y nombre, sin contraseña):
  ```bash
  railway variables --service conduit --kv | grep '^DATABASE_URL=' | cut -d= -f2- | sed -E 's#^[a-z]+://.*@##'
  ```

```bash
umask 077
mkdir -p ~/Backups/conduit && chmod 700 ~/Backups/conduit
# misma URL pública, con el nombre de la base cambiado a `conduit`
export PGURL="$(railway variables --service <servicio-postgres> --kv | grep '^DATABASE_PUBLIC_URL=' | cut -d= -f2- | sed -E 's#/[^/?]*(\?.*)?$#/conduit\1#')"
# comprobación previa: debe salir `conduit` y conteos > 0; si sale `railway` o ceros, NO sigas
psql "$PGURL" -Atc 'select current_database(), (select count(*) from "Tenant"), (select count(*) from "Conversation")'
pg_dump --format=custom --no-owner --file ~/Backups/conduit/conduit-$(date +%Y%m%d-%H%M).dump "$PGURL"
ls -lh ~/Backups/conduit/
```

Deja `PGURL` definida solo mientras la necesites (la usa §3 para comprobar la versión) y ejecuta `unset PGURL` al terminar.
La URL con contraseña es visible en `ps` mientras corre el comando: hazlo en tu máquina, no en un equipo compartido.

Si el nombre del servicio o la variable difieren, ajústalos; confirma el destino antes de ejecutar. Si la comprobación previa no devuelve `conduit`, detente antes del `pg_dump`.

Frecuencia mínima: antes de cada migración y antes de cada despliegue que toque datos.

## 3. Prueba de restauración en base copia (C0.2)

Nunca restaures sobre producción en esta prueba. Usa Postgres local desechable (misma versión mayor que Railway: al 11-dic-2026 es PostgreSQL 18; comprueba con `psql "$PGURL" -c 'show server_version'`). El `pg_restore` del host debe ser de versión igual o mayor que la del servidor.

```bash
docker run -d --name conduit-restore -e POSTGRES_PASSWORD=restore -p 127.0.0.1:55432:5432 postgres:18
until docker exec conduit-restore pg_isready -U postgres; do sleep 1; done
docker exec conduit-restore createdb -U postgres conduit_copy
pg_restore --no-owner --exit-on-error -d "postgresql://postgres:restore@localhost:55432/conduit_copy" ~/Backups/conduit/<archivo>.dump
```

Comparación de conteos (ejecútala en la copia y, con confirmación, en producción; deben coincidir salvo escrituras recientes):

```sql
SELECT 'Tenant' t, count(*) FROM "Tenant"
UNION ALL SELECT 'Message', count(*) FROM "Message"
UNION ALL SELECT 'Conversation', count(*) FROM "Conversation"
UNION ALL SELECT 'BotConfig', count(*) FROM "BotConfig"
UNION ALL SELECT 'WhatsAppSession', count(*) FROM "WhatsAppSession"
UNION ALL SELECT 'WhatsAppConnection', count(*) FROM "WhatsAppConnection"
UNION ALL SELECT 'WebhookEndpoint', count(*) FROM "WebhookEndpoint";
```

Verificación de migraciones en la copia (estado esperado: al día):

```bash
cd messaging-service
DATABASE_URL="postgresql://postgres:restore@localhost:55432/conduit_copy" pnpm exec prisma migrate status
```

Limpieza: `docker rm -f conduit-restore`.

Criterio: restauración sin errores, `migrate status` al día y conteos coherentes. Anota fecha y resultado al pie.

## 4. Id del tenant de producción (C0.3)

El esquema usa `@default("default")` y `DEFAULT_TENANT_ID` también es `"default"`, pero `Tenant.id` es un UUID por defecto: verificado: el tenant real **no** se llama así (ver el resultado más abajo).

Antes de consultar producción: mostrar host y nombre de la base y esperar confirmación explícita. Base a consultar: `conduit` (no `railway`). Solo lectura; ejecútalas con `PGOPTIONS='-c default_transaction_read_only=on' psql "$PGURL" -f consulta.sql` (protege la sesión por defecto; no uses `SET` dentro del archivo):

```sql
SELECT id, slug, "isActive" FROM "Tenant";
SELECT "tenantId", count(*) FROM "Message" GROUP BY 1;
SELECT "tenantId", count(*) FROM "BotConfig" GROUP BY 1;
SELECT "tenantId", count(*) FROM "Conversation" GROUP BY 1;
-- huérfanas (tenantId sin fila en Tenant); esperado: 0 filas
SELECT 'Conversation' t, c."tenantId", count(*) FROM "Conversation" c LEFT JOIN "Tenant" t ON t.id = c."tenantId" WHERE t.id IS NULL GROUP BY 2;
SELECT 'Message' t, m."tenantId", count(*) FROM "Message" m LEFT JOIN "Tenant" t ON t.id = m."tenantId" WHERE t.id IS NULL GROUP BY 2;
```

Resultado verificado el 11-dic-2026: un solo `Tenant` activo con id UUID y un slug propio; `BotConfig`, `Conversation` y `Message` usan ese id; cero huérfanas. El id no se anota en este repo público.

Pendiente para C3.2: el servicio `conduit` define `DEFAULT_TENANT_ID` con un valor que no es ese UUID. Revisar en el código qué hace esa variable (si se usa como tenant, falla; si no se usa, retirarla) y comprobar con solo lectura `Template`, `Tag`, `User` y `WebhookEndpoint`, que también tienen `@default("default")`. C3.2 no debe empezar sin esto.

## 5. Criterio de aceptación de C0

- [x] Clave respaldada fuera de Railway y huella verificada.
- [x] Dump reciente hecho y restauración probada en base copia (11-dic-2026).
- [x] Id del tenant confirmado (UUID, sin huérfanas; valor no anotado en este repo).
- [x] CI en verde en el último commit de `main`.
- [x] `ANTHROPIC_CACHE_TTL=1h` verificado en producción.
- [ ] Decisión sobre Railway Pro (backups programados + PITR) o rutina de dump manual.

## Resultado de la prueba de restauración (11-dic-2026)

- Servidor Railway: PostgreSQL 18; `pg_dump` 18.1 y restauración en `postgres:18`, sin errores (`--exit-on-error`).
- Conteos de la copia, idénticos a producción: `Tenant` 1, `Message` 29, `Conversation` 258, `BotConfig` 1, `WhatsAppConnection` 1, `WebhookEndpoint` 1, `WhatsAppSession` 0.
- `prisma migrate status` sobre la copia: esquema al día.
- Observación: en esa copia la única `WhatsAppConnection` está `DISCONNECTED` y `WhatsAppSession` está vacía. Confirmar de dónde recibe hoy WhatsApp el bot de producción antes de depender de esta tabla en C1.3 y C5.5.
