# Changelog

Formato: una sección por tag `conduit-vX.Y.Z`. Proceso en `messaging-service/docs/RELEASING.md`.

## 0.1.9 — 2026-12-19

- Corrección (C4.5): el modelo por defecto de Anthropic era `claude-haiku-4-6`, que no existe; ahora es `claude-haiku-5-5` (ningún bot de producción lo usaba: todos tienen modelo explícito). La tabla de precios de los especialistas cotizaba cualquier Haiku a 1/5 USD por millón de tokens, diez veces más que Haiku 5.x (0,1/0,5); ahora separa `claude-haiku-4` y `claude-haiku-5`. Una versión de Haiku sin entrada queda sin precio (costo `null`) y la evaluación avisa por stderr que el tope de costo no la cubre. Un prefijo corto en `SPECIALISTS_PRICE_TABLE` (p. ej. `claude-haiku`) reemplaza a las entradas base que cubre. Sin migraciones.

## 0.1.8 — 2026-12-18

- Corrección: la regla `rule.business_vocabulary` no se podía guardar con más de 6 palabras porque el validador genérico de `variants` limitaba toda lista a 6 textos (HTTP 400 «Definición de intención inválida»). Ahora `variants.words` de esa regla admite hasta 40, su tope propio. Sin migraciones.

## 0.1.7 — 2026-12-18

Incluye 4 migraciones nuevas (aditivas salvo D2, que contrae `tenantId` a obligatorio con guardia y reversa manual). Se publica como patch por decisión explícita; `release:status` sugería minor.

- Esquema (C3.1, D2 «contraer»): `tenantId` pasa a **obligatorio** en las 18 tablas hijas y cada relación padre→hijo se vuelve una llave foránea compuesta `(id, tenantId)`: la base rechaza, por sí sola, un hijo de la empresa B colgado de un padre de A. Migración `20261219180000_c3_1_tenant_children_contract` (guardia que aborta si queda algún `tenantId` nulo, FK `NOT VALID` + `VALIDATE`, `lock_timeout` 5 s); se agregan únicos `(id, tenantId)` en 8 padres y `ExternalDataEvent` gana su FK (cascada con el bot). El código pasa `tenantId` explícito al crear (los jobs lo toman de la fila padre ya leída, no del payload), y los triggers de D1 siguen como red de seguridad hasta D3. Reversa manual en `prisma/rollbacks/d2_down.sql`. 5 pruebas nuevas de integridad en base de datos.

- WhatsApp (fusión automática de líneas): `LINE_AUTO_ADOPT` pasa a `true` por defecto y la fusión ya no espera a que la conexión anterior esté inactiva. Cuando una conexión nueva se conecta con el mismo número en el mismo tenant, se adopta en la original (conserva id, bot, contactos y bajas; la sesión nueva reemplaza a la vieja) salvo que la original esté BANNED. Antes había que llamar a `POST whatsapp/connections/:keepId/adopt/:retireId` a mano y, mientras tanto, dos sockets del mismo número podían responder dos veces. `LINE_AUTO_ADOPT=false` la apaga. Sin migraciones.

- WhatsApp (resiliencia): con migraciones sin aplicar en la base, `BaileysSessionManager.start` ya no abre el socket (responde 503 con la lista de migraciones pendientes y el comando para aplicarlas). Antes abría la sesión, las credenciales no se guardaban (`column does not exist`), WhatsApp pedía reiniciar (515) en bucle y el QR quedaba en «conectando». Además, las escrituras de la sesión ya no se reintentan cuando falta una tabla o columna (P2021/P2022). Sin migraciones.

- Esquema (C3.1, D1 «expandir»): columna `tenantId` **opcional** en 18 tablas hijas (AiModelConfig, WhatsAppSession, BotMessage, ToolDefinition, ToolInvocation, WebhookDelivery, WhatsAppContact, BotEscalationContact, ExternalVariable, ExternalDataEvent, DeadLetterMessage, BotAiSettings, BotPromptTemplate, WebhookMapping, BotClaimRule, BotIntent, MessageAttempt, TemplateTag). Un trigger `BEFORE INSERT` la rellena desde el padre cuando llega vacía, y la migración `20261219120000_c3_1_tenant_children_expand` rellena las filas existentes (SQL por conjuntos, idempotente, sin tocar `updatedAt`). El código no cambia: la versión anterior sigue funcionando. D2 la volverá obligatoria. Reversa manual en `prisma/rollbacks/d1_down.sql`.

- Seguridad (C3.5): guardia global `ExplicitAuthGuard` que cierra por defecto. Una ruta nueva sin `@UseGuards` ni `@Public()` responde 403 en vez de quedar abierta. No cambia ninguna ruta actual (una prueba revisa todas las rutas reales: todas declaran su autenticación).
- Rendimiento (C3.6): índices `Message(tenantId, scheduledAt)` y `Conversation(botConfigId, lastMessageAt)`, los que usan los listados paginados con `skip`/`take`. Migración `20261218160000_list_indexes` (`CREATE INDEX IF NOT EXISTS`; bloquea escrituras de esas dos tablas mientras se construye, segundos con el volumen actual).

- Esquema (C3.2): se quita `@default("default")` de `tenantId` en Template, Tag, Message, BotConfig, Conversation y WebhookEndpoint. Un registro nuevo sin tenant falla en vez de caer en el tenant `default`. Migración `20261218150000_drop_tenant_defaults`: solo `DROP DEFAULT` por columna, no toca filas ni bloquea escrituras. Todos los `create` del código ya pasaban el tenant (tsc lo comprueba).
- Limpieza (C3.7): se borra `BotConfigService.findOneWithSecret` (sin usos). La variable `DEFAULT_TENANT_ID` ya no se lee (nada la usaba); se puede borrar del servicio en Railway.

- Bot (vocabulario del negocio, C2.3): nueva regla por bot `rule.business_vocabulary` (`variants.words`: palabras o raíces con `*`; `config.reason`: los temas que el bot nombra en sus instrucciones). Sustituye las listas de palabras del spa que estaban en el código (silencio en chat traspasado, "es del negocio", instrucciones de reintento). Sin regla activa rige un respaldo neutro (precio, producto, servicio, agendar, reservar, disponibilidad…): **un bot que agenda citas debe publicar la regla o dejará de reconocer palabras como `cita` o `cupo`**. La instrucción de reintento ya no nombra herramientas concretas y la detección de "el equipo te escribirá" no depende de la palabra "spa". Sin migraciones.

- Bot (espera del equipo): nueva regla por bot `rule.team_wait` (clave reservada). Mientras el equipo define algo que la clienta espera, el bot deja de callar hasta una hora y responde guiado por la nota de la regla (`config.reason`, obligatoria, hasta 600 caracteres). Solo actúa en modo `ACTIVE`; sin regla activa el bot espera en silencio, como antes. Si leer la regla falla, también espera en silencio.
- Bot (foto repetida): si el bot ya pidió la foto y la clienta no la envió, una respuesta que la pide otra vez se descarta una vez y se le pide otra al modelo (que avise al equipo o responda lo que preguntó). Métrica `photoRepeatBlocked`.
- Bot (conversación terminada): nueva regla por bot `rule.conversation_end` (clave reservada, sin configuración). Con la regla en `ACTIVE`, un mensaje que despide o cierra el tema ("eso es todo", "nos vemos el viernes", "bendiciones", "no, gracias" tras "¿algo más?") se guarda sin respuesta, igual que los acuses de recibo. Una pregunta de cortesía del bot ("¿algo más?") no cuenta como pregunta abierta, pero un "sí" o "claro" a ella sí se responde. Nunca se ignora con números, preguntas, palabras fuera del vocabulario de cierre o una pregunta real abierta del bot. Sin la regla activa nada cambia: solo se registra la métrica `closureShadow` y un log `[SHADOW]`; con ella activa, `closureIgnored`.
- Bot (texto neutro): los avisos y las instrucciones del sistema que el bot genera dicen "el cliente" en vez de "la clienta", para que un bot de otro negocio no hable en femenino por defecto. El marcador reservado anterior (`[la clienta ya envió una imagen…]`) sigue neutralizándose para no dejar pasar historial viejo. No cambia ninguna clave, herramienta ni contrato.
- Cola de fallidos (descartar): nuevo `POST /api/v1/dead-letters/:messageId/discard`. Saca un mensaje muerto de la lista de fallidos sin enviarlo: queda `CANCELLED`, el registro de la DLQ se conserva como revisado (`reviewedBy`, `reviewedAt`) y se emite `message.cancelled`. Es idempotente y responde 409 si el mensaje ya se reencoló. `GET /dead-letters` deja de listar los descartados; con `?includeDiscarded=true` aparecen.
- Verificación (pasaporte): el pasaporte firmado que Conduit envía al backend en `X-Conduit-Verification` incluye `reasonCodes` (los códigos de las reglas que fallaron o pasaron). Cambio aditivo: `version` sigue en 1 y los backends que no lo conocen lo ignoran.
- Bot (foto neutra, C2.2b): sin una regla `rule.photo_request` activa, el bot ya no reconoce ningún pedido de foto (antes asumía `cabello`/`pelo`) y el aviso al equipo es genérico. Un bot nuevo no hereda palabras de un negocio y tampoco confunde otras fotos (como un comprobante) con el pedido. Los bots que ya publicaron su regla no cambian; el de Leonice la tiene activa en producción. Aviso: un bot sin la regla pierde el aviso por foto hasta que la publique.
- Sin migraciones.

## 0.1.6 — 2026-12-15

- Bot (negocio por configuración): nueva regla por bot `rule.photo_request` (clave reservada). Sus palabras (`variants.subjects`, hasta 6) definen qué foto pide el bot ("envíame una foto de tu cabello") y `config.reason` es el aviso al equipo cuando la clienta la envía. Solo actúa en modo `ACTIVE`; se valida al guardar. Sin regla activa, el bot usa exactamente las palabras y el aviso de antes (`cabello`, `pelo`), así que no cambia nada para los bots existentes.
- Sin migraciones. Las claves del contexto de la conversación (`fotoPedidaEn`, `esperaRespuestaEquipo`) no cambian.
- Documentación: ejemplos de la API y comentarios sin referencias a un negocio concreto.

## 0.1.5 — 2026-12-14

- **Migración aditiva** `20261214160000_webhook_event_contract`: columnas con valor por defecto (`payloadVersion`, `includeContactData`, `eventId`, `redeliveries`, `eventSequence`) y tres índices en `WebhookDelivery`. Se aplica al arrancar.
- Webhooks: formato por endpoint. `payloadVersion` 1 (por defecto) envía exactamente lo de antes; 2 añade `id`, `type`, `version`, `tenantId`, `occurredAt`, `aggregateType`, `aggregateId` y `sequence`. Cada evento tiene un id común a todos los endpoints.
- Webhooks: `'*'` cubre solo los tipos ya existentes; los nuevos exigen suscripción explícita y formato 2, y https en producción si llevan datos de contacto.
- API: `PATCH /api/v1/webhooks/:id` (eventos, formato, datos de contacto) y `POST /api/v1/webhooks/:id/deliveries/:deliveryId/redeliver`. El listado de entregas oculta el contacto y el texto de los tipos nuevos.
- Webhooks: se crean todas las entregas antes de encolar; un barrido cada minuto vuelve a encolar las que quedaron sin job (solo las creadas desde esta versión, máximo 24 h). Los cuerpos de los tipos nuevos se borran a los 30 días.
- Eventos nuevos (solo para endpoints con suscripción explícita): `message.received`, `handoff.requested` (con `paused` y `teamNotified`) y `team.notified` (aviso sin pausa). El mensaje o la pausa se guardan en la misma transacción que su entrega. Sin suscriptores no cambia nada, y si registrar el evento falla, el mensaje o la pausa se guardan igual. Un mismo caso puede emitir `handoff.requested` más de una vez cuando el bot no queda pausado.
- Eventos de conversación: `conversation.opened` (`reason`: `new` o `reopened`), `conversation.restarted` (inactividad) y `conversation.closed`.
- `bot.paused` (`source`: `panel`, `abuse`, `spam`, `rate_limit`) y `bot.resumed` (panel). Las pausas de un traspaso solo emiten `handoff.requested`; una pausa que vence no emite nada (usar `pausedUntil`).
- `handoff.claimed`: primera respuesta del equipo en las 24 h siguientes a un traspaso, una vez por traspaso.
- `conversation.stalled`: el barrido agotó sus intentos y hay un mensaje sin responder hace más de 10 min, sin pausa, baja ni equipo atendiendo o consultado; una vez hasta que salga otra respuesta. Requiere `PENDING_SWEEPER_ENABLED=true`.
- `connection.status`: solo cuando el estado cambia; nunca incluye el QR. La fusión de líneas (`adopt`) no lo emite.

## 0.1.4

- Bot (reinicio por inactividad): ya no borra la memoria fija de la conversación (`memoriaFija`), pero un dato fijado se presenta como vigente solo mientras tenga menos de 24 h; pasado ese tiempo no entra al prompt. El cierre explícito de la conversación sigue limpiándola.
- Bot (reinicio por inactividad): no se reinicia si hay un hilo abierto, es decir, un flujo reducido vigente o una pausa del bot que todavía no vence. Con la pausa vencida o reanudada, el reinicio ocurre como antes.
- Bot (promos y avisos): el enfriamiento de plantillas y avisos (promo, aviso de Leo, etc.) se guarda en el contexto de la conversación (claves `disparoEn:<intención>`, que no llegan al prompt) además de la memoria. Un reinicio del servicio ya no repite una promo dentro de su ventana. `markNoticesDelivered` pasa a ser asíncrono; si no se puede guardar, el turno no falla. Sin migraciones.

## 0.1.3

- Bot: tras un reinicio o reconexión, `recoverPending` también retoma las conversaciones en las que el equipo ya respondió una consulta (antes solo buscaba las que terminaban con un mensaje de la clienta y esa reanudación se perdía). Misma ventana que `teamAnswerToResume`; si la consulta nueva falla, la recuperación existente sigue.
- Bot (preparación de la cola de turnos): el debounce usa una interfaz `TurnScheduler` y agenda solo ids (`TurnRef`); `BotRouter.runTurn` rehidrata la conversación y la configuración del bot desde la base al ejecutar. Sin cambio de cola todavía. Cambio de comportamiento deliberado: si el bot se apaga (o la conversación se borra) mientras un turno espera, el turno se descarta en vez de responder; tampoco responde si durante la rehidratación llegó un mensaje nuevo con su propio turno agendado.
- Bot: cerrar una conversación (`close`) ya no toca `lockedUntil`. Antes lo ponía en NULL sin soltar `processing`; si el dueño del turno moría antes de liberarlo, `acquireLock` no volvía a entrar y la conversación quedaba muda para siempre.
- Bot: se elimina `rerunRequested` (estado en memoria que otra instancia no vería). Si el turno vence mientras la conversación se procesa, se vuelve a agendar a los 2 s y cada pasada lee de la base todo lo pendiente; cierra la ventana en que un mensaje podía quedar sin respuesta al soltar el lock. Un mensaje que llega durante un turno se responde ~2 s después de terminar (antes, inmediatamente).
- Bot: reanudar el bot desde el panel agenda el turno en vez de ejecutarlo en la instancia que recibió la petición HTTP.
- Bot: turnos como jobs diferidos de BullMQ (cola `conduit-bot-turns`) detrás de `BOT_TURNS_QUEUE_ENABLED` (apagado por defecto; con el flag apagado no se crea cola ni worker y el comportamiento es el actual). Nueva variable `BOT_TURNS_CONCURRENCY`. Un puntero por chat en Redis (clave con HMAC, sin teléfono) decide cuál es el último turno; reemplazados y cancelados se descartan; un puntero huérfano se reclama; si Redis falla se usa el temporizador en memoria. Un reinicio ya no pierde la espera. Rollback: apagar el flag.
- Bot (cola de turnos): pruebas de caos con fallos inyectados (Redis y cola caídos, ack perdido) y concurrencia; corrige turnos duplicados cuando el respaldo local reemplaza a un job vivo, punteros huérfanos tras un ack perdido y `requeue` con compare-and-set (ya no pisa un reset ni resucita un cancel).
- Bot (señal de dueña activa): el ack de entrega y la lectura de un mensaje que envió el propio bot ya no cuentan como "la dueña está escribiendo" (antes, tras cada burbuja el bot se difería o descartaba sus respuestas ~20–30 s). El registro de ids enviados por el bot conserva 30 min (tope 5000) para reconocer acks y ecos tardíos. Nuevos contadores y eventos `bot_event=…` (con el chat enmascarado) para monitorear descartes, bloqueos y recuperaciones.
- Bot (el equipo atiende el chat): una sola fuente de verdad (`HumanPresenceService`: memoria + base de datos) en lugar de cuatro comprobaciones sueltas. Se vuelve a comprobar contra la base antes de ejecutar herramientas con efectos, al terminar la IA y justo antes de publicar. Si el equipo entró durante el turno: una reserva ya hecha se confirma a la clienta (sin saludo ni promo), una escritura sin confirmación avisa al equipo (sin pausar) y se reintenta, un traspaso del modelo no suelta su texto y el resto se descarta y se reagenda. Falla cerrado si no se puede comprobar. Una herramienta bloqueada no suma rachas de fallo (no puede acabar en un traspaso). Las plantillas descartadas no cuentan como entregadas (saludo, promo).
- Bot (mensajes del equipo): reacciones, borrados, ediciones y votos ya no cancelan el turno de la clienta; stickers, videos, ubicaciones, contactos y encuestas del equipo cuentan como atención (se registra `actividadEquipoEn` sin crear un mensaje saliente, para no dar por respondida a la clienta) y reagendan lo pendiente. Efecto visible: la ventana mínima de espera por actividad del equipo pasa de ~20 a 30 s.
- Bot (traspaso): si el equipo ya atiende el chat, un traspaso tardío avisa igual (la notificación al equipo nunca se bloquea) pero no vuelve a pausar el bot. `notifyTeam` (alerta de foto) sigue sin pausar.
- Bot (reserva del turno): si se pierde el lock de la conversación (otra instancia, o la base sin renovar en 120 s) no se ejecutan herramientas con efectos ni se envían respuestas nuevas; solo sale la confirmación de lo ya hecho. Contadores `leaseLost` / `leaseLostWithEffects`.
- Bot (barrido de pendientes): cada 60 s, si `PENDING_SWEEPER_ENABLED=true` (apagado por defecto), se reagendan (`ifIdle`) las conversaciones conectadas con mensajes sin responder derivados de la base, aunque se haya perdido el puntero de Redis. «Reagendar» aquí es volver a programar la respuesta del bot, no tocar citas. Tope de 3 intentos por hora por conversación como red de seguridad y se salta la que ya se está procesando.
- Observabilidad: `GET /api/v1/bot/metrics` (autenticado) con los contadores del bot del proceso (takeover, lease, cola, descartes). Sin datos de clientas.
- Bot (pausa del panel): una pausa puesta por una persona a mitad de un turno frena las herramientas con efectos y el envío en curso (se reintenta al terminar la pausa; al reanudar desde el panel se atiende de inmediato). El traspaso del propio bot no cuenta: sigue en modo callado como siempre. El barrido ya no ve chats con pausa del equipo ni con actividad reciente del equipo sin texto.
- Sin migraciones.

## 0.1.2

- Mantenimiento sin cambio funcional del bot: lint en cero (0 errores, 0 warnings; antes 583 errores y ~130 warnings), corregido desde la causa.
- Tipado: `botConfig` del turno usa el tipo real de Prisma (`RoutingBotConfig`) en vez de `any`; `useUnknownInCatchVariables` activado.
- Baileys: los handlers de `messages.upsert`, `connection.update` y `creds.update` capturan y registran sus errores (`guarded()`); un fallo ya no es un `unhandledRejection`.
- Auth: `JwtStrategy` usa `getOrThrow('JWT_SECRET')` (falla al arrancar sin secreto); `@types/bcrypt` y `@types/passport-jwt`.
- Arranque: `main.ts` registra el fallo de `bootstrap()` y sale con código 1.
- Tools GET: los arrays en query se envían como `a,b` (formato conservado, con prueba).
- Imagen: se elimina el `systemPrompt` que se pasaba entre capas sin usarse.
- Sin migraciones.
- Nota: 0.1.1 nunca se etiquetó; sus cambios (abajo) se publican junto con esta versión, que es el primer tag después de `conduit-v0.1.0`.

## 0.1.1

- Seguridad: `protobufjs` 7.6.6 (GHSA-vr58-973w-rrxh y GHSA-85hq-9rm8-3w8q) por override; `pnpm audit --prod` limpio.
- El log de arranque imprime `Conduit vX.Y.Z · commit <sha>`.
- Sistema de versionado: `release:status`, `release:check`, `release:tag`, checklist, regla de versión y CI.
- Nota: `package.json` marcaba 0.0.1 en `conduit-v0.1.0`; desde 0.1.1 coincide siempre con el tag.

## 0.1.0 — línea base estable (producción)

Commit `226da7d` (PR #18). Primera versión etiquetada; corresponde a lo desplegado en Railway.

- Baileys 7.0.2 (libsignal 6.0.1) y avisos de sesión/recuperación de WhatsApp más rápidos y sin falsos positivos.
- Hotfix 405: se usa la versión vigente de WhatsApp Web y nunca se purga una sesión emparejada.
- Bot: confirmaciones sin repetir, "sí, muévela" y similares cuentan como confirmación, pulido de formato por burbujas.
- Dockerfile: copia `pnpm-workspace.yaml` antes de instalar con `--frozen-lockfile`.
- 74 migraciones de Prisma (la última: `20261204000000_tool_effect_confirmation`).
