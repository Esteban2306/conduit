-- C3.2: un registro nuevo sin tenant falla en vez de caer en el tenant "default".
-- Solo quita el valor por defecto de la columna: no toca ninguna fila existente.
ALTER TABLE "Template" ALTER COLUMN "tenantId" DROP DEFAULT;
ALTER TABLE "Tag" ALTER COLUMN "tenantId" DROP DEFAULT;
ALTER TABLE "Message" ALTER COLUMN "tenantId" DROP DEFAULT;
ALTER TABLE "BotConfig" ALTER COLUMN "tenantId" DROP DEFAULT;
ALTER TABLE "Conversation" ALTER COLUMN "tenantId" DROP DEFAULT;
ALTER TABLE "WebhookEndpoint" ALTER COLUMN "tenantId" DROP DEFAULT;
