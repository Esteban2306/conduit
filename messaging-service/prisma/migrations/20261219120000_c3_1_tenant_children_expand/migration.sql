-- C3.1 / D1 (expandir): "tenantId" opcional en las tablas hijas.
-- 1) La columna se agrega sin restricción (solo metadatos, instantáneo).
-- 2) Un trigger BEFORE INSERT la rellena desde el padre cuando llega NULL: el código
--    anterior, los trabajos en vuelo y los INSERT crudos siguen funcionando.
-- 3) El backfill es por conjuntos, idempotente (solo filas con NULL) y no toca
--    "updatedAt" ni ningún otro dato.
-- D2 la vuelve obligatoria. Reversa: prisma/rollbacks/d1_down.sql (no se aplica sola).
SET lock_timeout = '5s';


-- AiModelConfig
ALTER TABLE "AiModelConfig" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_AiModelConfig"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := COALESCE((SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = NEW."botConfigId"), (SELECT p."tenantId" FROM "Specialist" p WHERE p.id = NEW."specialistId"));
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "AiModelConfig";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "AiModelConfig" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_AiModelConfig"();
UPDATE "AiModelConfig" c SET "tenantId" = COALESCE((SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = c."botConfigId"), (SELECT p."tenantId" FROM "Specialist" p WHERE p.id = c."specialistId")) WHERE c."tenantId" IS NULL;

-- WhatsAppSession
ALTER TABLE "WhatsAppSession" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_WhatsAppSession"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "WhatsAppConnection" p WHERE p.id = NEW."connectionId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "WhatsAppSession";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "WhatsAppSession" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_WhatsAppSession"();
UPDATE "WhatsAppSession" c SET "tenantId" = (SELECT p."tenantId" FROM "WhatsAppConnection" p WHERE p.id = c."connectionId") WHERE c."tenantId" IS NULL;

-- BotMessage
ALTER TABLE "BotMessage" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_BotMessage"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "Conversation" p WHERE p.id = NEW."conversationId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "BotMessage";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "BotMessage" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_BotMessage"();
UPDATE "BotMessage" c SET "tenantId" = (SELECT p."tenantId" FROM "Conversation" p WHERE p.id = c."conversationId") WHERE c."tenantId" IS NULL;

-- ToolDefinition
ALTER TABLE "ToolDefinition" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_ToolDefinition"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = NEW."botConfigId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "ToolDefinition";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "ToolDefinition" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_ToolDefinition"();
UPDATE "ToolDefinition" c SET "tenantId" = (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = c."botConfigId") WHERE c."tenantId" IS NULL;

-- ToolInvocation
ALTER TABLE "ToolInvocation" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_ToolInvocation"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "Conversation" p WHERE p.id = NEW."conversationId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "ToolInvocation";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "ToolInvocation" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_ToolInvocation"();
UPDATE "ToolInvocation" c SET "tenantId" = (SELECT p."tenantId" FROM "Conversation" p WHERE p.id = c."conversationId") WHERE c."tenantId" IS NULL;

-- WebhookDelivery
ALTER TABLE "WebhookDelivery" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_WebhookDelivery"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "WebhookEndpoint" p WHERE p.id = NEW."webhookId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "WebhookDelivery";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "WebhookDelivery" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_WebhookDelivery"();
UPDATE "WebhookDelivery" c SET "tenantId" = (SELECT p."tenantId" FROM "WebhookEndpoint" p WHERE p.id = c."webhookId") WHERE c."tenantId" IS NULL;

-- WhatsAppContact
ALTER TABLE "WhatsAppContact" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_WhatsAppContact"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "WhatsAppConnection" p WHERE p.id = NEW."connectionId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "WhatsAppContact";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "WhatsAppContact" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_WhatsAppContact"();
UPDATE "WhatsAppContact" c SET "tenantId" = (SELECT p."tenantId" FROM "WhatsAppConnection" p WHERE p.id = c."connectionId") WHERE c."tenantId" IS NULL;

-- BotEscalationContact
ALTER TABLE "BotEscalationContact" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_BotEscalationContact"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = NEW."botConfigId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "BotEscalationContact";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "BotEscalationContact" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_BotEscalationContact"();
UPDATE "BotEscalationContact" c SET "tenantId" = (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = c."botConfigId") WHERE c."tenantId" IS NULL;

-- ExternalVariable
ALTER TABLE "ExternalVariable" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_ExternalVariable"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = NEW."botConfigId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "ExternalVariable";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "ExternalVariable" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_ExternalVariable"();
UPDATE "ExternalVariable" c SET "tenantId" = (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = c."botConfigId") WHERE c."tenantId" IS NULL;

-- ExternalDataEvent
ALTER TABLE "ExternalDataEvent" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_ExternalDataEvent"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = NEW."botConfigId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "ExternalDataEvent";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "ExternalDataEvent" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_ExternalDataEvent"();
UPDATE "ExternalDataEvent" c SET "tenantId" = (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = c."botConfigId") WHERE c."tenantId" IS NULL;

-- DeadLetterMessage
ALTER TABLE "DeadLetterMessage" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_DeadLetterMessage"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "Message" p WHERE p.id = NEW."messageId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "DeadLetterMessage";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "DeadLetterMessage" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_DeadLetterMessage"();
UPDATE "DeadLetterMessage" c SET "tenantId" = (SELECT p."tenantId" FROM "Message" p WHERE p.id = c."messageId") WHERE c."tenantId" IS NULL;

-- BotAiSettings
ALTER TABLE "BotAiSettings" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_BotAiSettings"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = NEW."botConfigId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "BotAiSettings";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "BotAiSettings" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_BotAiSettings"();
UPDATE "BotAiSettings" c SET "tenantId" = (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = c."botConfigId") WHERE c."tenantId" IS NULL;

-- BotPromptTemplate
ALTER TABLE "BotPromptTemplate" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_BotPromptTemplate"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = NEW."botConfigId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "BotPromptTemplate";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "BotPromptTemplate" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_BotPromptTemplate"();
UPDATE "BotPromptTemplate" c SET "tenantId" = (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = c."botConfigId") WHERE c."tenantId" IS NULL;

-- WebhookMapping
ALTER TABLE "WebhookMapping" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_WebhookMapping"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = NEW."botConfigId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "WebhookMapping";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "WebhookMapping" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_WebhookMapping"();
UPDATE "WebhookMapping" c SET "tenantId" = (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = c."botConfigId") WHERE c."tenantId" IS NULL;

-- BotClaimRule
ALTER TABLE "BotClaimRule" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_BotClaimRule"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = NEW."botConfigId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "BotClaimRule";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "BotClaimRule" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_BotClaimRule"();
UPDATE "BotClaimRule" c SET "tenantId" = (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = c."botConfigId") WHERE c."tenantId" IS NULL;

-- BotIntent
ALTER TABLE "BotIntent" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_BotIntent"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = NEW."botConfigId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "BotIntent";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "BotIntent" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_BotIntent"();
UPDATE "BotIntent" c SET "tenantId" = (SELECT p."tenantId" FROM "BotConfig" p WHERE p.id = c."botConfigId") WHERE c."tenantId" IS NULL;

-- MessageAttempt
ALTER TABLE "MessageAttempt" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_MessageAttempt"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "Message" p WHERE p.id = NEW."messageId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "MessageAttempt";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "MessageAttempt" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_MessageAttempt"();
UPDATE "MessageAttempt" c SET "tenantId" = (SELECT p."tenantId" FROM "Message" p WHERE p.id = c."messageId") WHERE c."tenantId" IS NULL;

-- TemplateTag
ALTER TABLE "TemplateTag" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;
CREATE OR REPLACE FUNCTION "c3_fill_tenant_TemplateTag"() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS NULL THEN
    NEW."tenantId" := (SELECT p."tenantId" FROM "Template" p WHERE p.id = NEW."templateId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "c3_fill_tenant" ON "TemplateTag";
CREATE TRIGGER "c3_fill_tenant" BEFORE INSERT ON "TemplateTag" FOR EACH ROW EXECUTE FUNCTION "c3_fill_tenant_TemplateTag"();
UPDATE "TemplateTag" c SET "tenantId" = (SELECT p."tenantId" FROM "Template" p WHERE p.id = c."templateId") WHERE c."tenantId" IS NULL;

RESET lock_timeout;
