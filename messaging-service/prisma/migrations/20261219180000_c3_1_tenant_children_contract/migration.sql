-- release-ack: destructive SET NOT NULL en tenantId (guardia inicial aborta si hay nulos); reversa en prisma/rollbacks/d2_down.sql
-- C3.1 D2 (contraer): tenantId obligatorio y llaves foráneas compuestas (id, tenantId).
-- Precondición: D1 aplicada y backfill completo (la guardia aborta si no).
-- Las FK se crean NOT VALID y se validan al final. Prisma corre el archivo en una sola
-- transacción, así que los bloqueos duran hasta el COMMIT: aplicarla con poco tráfico
-- (en producción las tablas son pequeñas: ~3 mil filas en BotMessage).
SET lock_timeout = '5s';

DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM "AiModelConfig" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de AiModelConfig sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "BotAiSettings" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotAiSettings sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "BotClaimRule" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotClaimRule sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "BotEscalationContact" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotEscalationContact sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "BotIntent" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotIntent sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "BotMessage" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotMessage sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "BotPromptTemplate" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotPromptTemplate sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "DeadLetterMessage" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de DeadLetterMessage sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "ExternalDataEvent" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de ExternalDataEvent sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "ExternalVariable" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de ExternalVariable sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "MessageAttempt" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de MessageAttempt sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "TemplateTag" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de TemplateTag sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "ToolDefinition" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de ToolDefinition sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "ToolInvocation" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de ToolInvocation sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "WebhookDelivery" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de WebhookDelivery sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "WebhookMapping" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de WebhookMapping sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "WhatsAppContact" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de WhatsAppContact sin tenantId; corre el backfill de D1', n; END IF;
  SELECT count(*) INTO n FROM "WhatsAppSession" WHERE "tenantId" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de WhatsAppSession sin tenantId; corre el backfill de D1', n; END IF;

  -- Discrepancias de tenant entre hijo y padre y huérfanos
  SELECT count(*) INTO n FROM "TemplateTag" c JOIN "Template" p ON p."id" = c."templateId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de TemplateTag.templateId con tenantId distinto al de Template', n; END IF;
  SELECT count(*) INTO n FROM "TemplateTag" c JOIN "Tag" p ON p."id" = c."tagId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de TemplateTag.tagId con tenantId distinto al de Tag', n; END IF;
  SELECT count(*) INTO n FROM "AiModelConfig" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de AiModelConfig.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "AiModelConfig" c JOIN "Specialist" p ON p."id" = c."specialistId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de AiModelConfig.specialistId con tenantId distinto al de Specialist', n; END IF;
  SELECT count(*) INTO n FROM "BotAiSettings" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotAiSettings.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "BotPromptTemplate" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotPromptTemplate.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "Conversation" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de Conversation.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "BotMessage" c JOIN "Conversation" p ON p."id" = c."conversationId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotMessage.conversationId con tenantId distinto al de Conversation', n; END IF;
  SELECT count(*) INTO n FROM "MessageAttempt" c JOIN "Message" p ON p."id" = c."messageId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de MessageAttempt.messageId con tenantId distinto al de Message', n; END IF;
  SELECT count(*) INTO n FROM "WebhookDelivery" c JOIN "WebhookEndpoint" p ON p."id" = c."webhookId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de WebhookDelivery.webhookId con tenantId distinto al de WebhookEndpoint', n; END IF;
  SELECT count(*) INTO n FROM "DeadLetterMessage" c JOIN "Message" p ON p."id" = c."messageId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de DeadLetterMessage.messageId con tenantId distinto al de Message', n; END IF;
  SELECT count(*) INTO n FROM "WhatsAppSession" c JOIN "WhatsAppConnection" p ON p."id" = c."connectionId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de WhatsAppSession.connectionId con tenantId distinto al de WhatsAppConnection', n; END IF;
  SELECT count(*) INTO n FROM "ExternalVariable" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de ExternalVariable.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "WebhookMapping" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de WebhookMapping.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "ExternalDataEvent" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de ExternalDataEvent.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "WhatsAppContact" c JOIN "WhatsAppConnection" p ON p."id" = c."connectionId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de WhatsAppContact.connectionId con tenantId distinto al de WhatsAppConnection', n; END IF;
  SELECT count(*) INTO n FROM "MutedContact" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de MutedContact.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "ExternalIntegration" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de ExternalIntegration.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "ToolDefinition" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de ToolDefinition.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "ToolInvocation" c JOIN "ToolDefinition" p ON p."id" = c."toolDefinitionId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de ToolInvocation.toolDefinitionId con tenantId distinto al de ToolDefinition', n; END IF;
  SELECT count(*) INTO n FROM "ToolInvocation" c JOIN "Conversation" p ON p."id" = c."conversationId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de ToolInvocation.conversationId con tenantId distinto al de Conversation', n; END IF;
  SELECT count(*) INTO n FROM "BotEscalationContact" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotEscalationContact.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "BotClaimRule" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotClaimRule.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "BotIntent" c JOIN "BotConfig" p ON p."id" = c."botConfigId" WHERE c."tenantId" <> p."tenantId";
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % filas de BotIntent.botConfigId con tenantId distinto al de BotConfig', n; END IF;
  SELECT count(*) INTO n FROM "ExternalDataEvent" e WHERE NOT EXISTS (SELECT 1 FROM "BotConfig" b WHERE b."id" = e."botConfigId");
  IF n > 0 THEN RAISE EXCEPTION 'C3.1 D2: % ExternalDataEvent huérfanos (la nueva FK los rechazaría)', n; END IF;
END $$;

-- 1) Soltar las FK simples (se reemplazan por las compuestas)
ALTER TABLE "AiModelConfig" DROP CONSTRAINT IF EXISTS "AiModelConfig_botConfigId_fkey";
ALTER TABLE "AiModelConfig" DROP CONSTRAINT IF EXISTS "AiModelConfig_specialistId_fkey";
ALTER TABLE "BotAiSettings" DROP CONSTRAINT IF EXISTS "BotAiSettings_botConfigId_fkey";
ALTER TABLE "BotClaimRule" DROP CONSTRAINT IF EXISTS "BotClaimRule_botConfigId_fkey";
ALTER TABLE "BotEscalationContact" DROP CONSTRAINT IF EXISTS "BotEscalationContact_botConfigId_fkey";
ALTER TABLE "BotIntent" DROP CONSTRAINT IF EXISTS "BotIntent_botConfigId_fkey";
ALTER TABLE "BotMessage" DROP CONSTRAINT IF EXISTS "BotMessage_conversationId_fkey";
ALTER TABLE "BotPromptTemplate" DROP CONSTRAINT IF EXISTS "BotPromptTemplate_botConfigId_fkey";
ALTER TABLE "Conversation" DROP CONSTRAINT IF EXISTS "Conversation_botConfigId_fkey";
ALTER TABLE "DeadLetterMessage" DROP CONSTRAINT IF EXISTS "DeadLetterMessage_messageId_fkey";
ALTER TABLE "ExternalIntegration" DROP CONSTRAINT IF EXISTS "ExternalIntegration_botConfigId_fkey";
ALTER TABLE "ExternalVariable" DROP CONSTRAINT IF EXISTS "ExternalVariable_botConfigId_fkey";
ALTER TABLE "MessageAttempt" DROP CONSTRAINT IF EXISTS "MessageAttempt_messageId_fkey";
ALTER TABLE "MutedContact" DROP CONSTRAINT IF EXISTS "MutedContact_botConfigId_fkey";
ALTER TABLE "TemplateTag" DROP CONSTRAINT IF EXISTS "TemplateTag_tagId_fkey";
ALTER TABLE "TemplateTag" DROP CONSTRAINT IF EXISTS "TemplateTag_templateId_fkey";
ALTER TABLE "ToolDefinition" DROP CONSTRAINT IF EXISTS "ToolDefinition_botConfigId_fkey";
ALTER TABLE "ToolInvocation" DROP CONSTRAINT IF EXISTS "ToolInvocation_conversationId_fkey";
ALTER TABLE "ToolInvocation" DROP CONSTRAINT IF EXISTS "ToolInvocation_toolDefinitionId_fkey";
ALTER TABLE "WebhookDelivery" DROP CONSTRAINT IF EXISTS "WebhookDelivery_webhookId_fkey";
ALTER TABLE "WebhookMapping" DROP CONSTRAINT IF EXISTS "WebhookMapping_botConfigId_fkey";
ALTER TABLE "WhatsAppContact" DROP CONSTRAINT IF EXISTS "WhatsAppContact_connectionId_fkey";
ALTER TABLE "WhatsAppSession" DROP CONSTRAINT IF EXISTS "WhatsAppSession_connectionId_fkey";

-- 2) tenantId obligatorio
ALTER TABLE "AiModelConfig" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "BotAiSettings" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "BotClaimRule" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "BotEscalationContact" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "BotIntent" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "BotMessage" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "BotPromptTemplate" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "DeadLetterMessage" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "ExternalDataEvent" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "ExternalVariable" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "MessageAttempt" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "TemplateTag" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "ToolDefinition" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "ToolInvocation" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "WebhookDelivery" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "WebhookMapping" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "WhatsAppContact" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "WhatsAppSession" ALTER COLUMN "tenantId" SET NOT NULL;

-- 3) Únicos (id, tenantId) que sirven de destino de las FK compuestas
CREATE UNIQUE INDEX IF NOT EXISTS "BotAiSettings_botConfigId_tenantId_key" ON "BotAiSettings"("botConfigId", "tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "Conversation_id_tenantId_key" ON "Conversation"("id", "tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "DeadLetterMessage_messageId_tenantId_key" ON "DeadLetterMessage"("messageId", "tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "Message_id_tenantId_key" ON "Message"("id", "tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "Specialist_id_tenantId_key" ON "Specialist"("id", "tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "Tag_id_tenantId_key" ON "Tag"("id", "tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "Template_id_tenantId_key" ON "Template"("id", "tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "ToolDefinition_id_tenantId_key" ON "ToolDefinition"("id", "tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "WebhookEndpoint_id_tenantId_key" ON "WebhookEndpoint"("id", "tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "WhatsAppConnection_id_tenantId_key" ON "WhatsAppConnection"("id", "tenantId");

-- 4) FK compuestas
ALTER TABLE "TemplateTag" ADD CONSTRAINT "TemplateTag_templateId_tenantId_fkey" FOREIGN KEY ("templateId", "tenantId") REFERENCES "Template"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "TemplateTag" ADD CONSTRAINT "TemplateTag_tagId_tenantId_fkey" FOREIGN KEY ("tagId", "tenantId") REFERENCES "Tag"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "AiModelConfig" ADD CONSTRAINT "AiModelConfig_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "AiModelConfig" ADD CONSTRAINT "AiModelConfig_specialistId_tenantId_fkey" FOREIGN KEY ("specialistId", "tenantId") REFERENCES "Specialist"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "BotAiSettings" ADD CONSTRAINT "BotAiSettings_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "BotPromptTemplate" ADD CONSTRAINT "BotPromptTemplate_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "BotMessage" ADD CONSTRAINT "BotMessage_conversationId_tenantId_fkey" FOREIGN KEY ("conversationId", "tenantId") REFERENCES "Conversation"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "MessageAttempt" ADD CONSTRAINT "MessageAttempt_messageId_tenantId_fkey" FOREIGN KEY ("messageId", "tenantId") REFERENCES "Message"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_webhookId_tenantId_fkey" FOREIGN KEY ("webhookId", "tenantId") REFERENCES "WebhookEndpoint"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "DeadLetterMessage" ADD CONSTRAINT "DeadLetterMessage_messageId_tenantId_fkey" FOREIGN KEY ("messageId", "tenantId") REFERENCES "Message"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "WhatsAppSession" ADD CONSTRAINT "WhatsAppSession_connectionId_tenantId_fkey" FOREIGN KEY ("connectionId", "tenantId") REFERENCES "WhatsAppConnection"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "ExternalVariable" ADD CONSTRAINT "ExternalVariable_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "WebhookMapping" ADD CONSTRAINT "WebhookMapping_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "ExternalDataEvent" ADD CONSTRAINT "ExternalDataEvent_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "WhatsAppContact" ADD CONSTRAINT "WhatsAppContact_connectionId_tenantId_fkey" FOREIGN KEY ("connectionId", "tenantId") REFERENCES "WhatsAppConnection"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "MutedContact" ADD CONSTRAINT "MutedContact_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "ExternalIntegration" ADD CONSTRAINT "ExternalIntegration_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "ToolDefinition" ADD CONSTRAINT "ToolDefinition_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "ToolInvocation" ADD CONSTRAINT "ToolInvocation_toolDefinitionId_tenantId_fkey" FOREIGN KEY ("toolDefinitionId", "tenantId") REFERENCES "ToolDefinition"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "ToolInvocation" ADD CONSTRAINT "ToolInvocation_conversationId_tenantId_fkey" FOREIGN KEY ("conversationId", "tenantId") REFERENCES "Conversation"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "BotEscalationContact" ADD CONSTRAINT "BotEscalationContact_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "BotClaimRule" ADD CONSTRAINT "BotClaimRule_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
ALTER TABLE "BotIntent" ADD CONSTRAINT "BotIntent_botConfigId_tenantId_fkey" FOREIGN KEY ("botConfigId", "tenantId") REFERENCES "BotConfig"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

-- 5) Validar (verifica coherencia de lo existente)
ALTER TABLE "TemplateTag" VALIDATE CONSTRAINT "TemplateTag_templateId_tenantId_fkey";
ALTER TABLE "TemplateTag" VALIDATE CONSTRAINT "TemplateTag_tagId_tenantId_fkey";
ALTER TABLE "AiModelConfig" VALIDATE CONSTRAINT "AiModelConfig_botConfigId_tenantId_fkey";
ALTER TABLE "AiModelConfig" VALIDATE CONSTRAINT "AiModelConfig_specialistId_tenantId_fkey";
ALTER TABLE "BotAiSettings" VALIDATE CONSTRAINT "BotAiSettings_botConfigId_tenantId_fkey";
ALTER TABLE "BotPromptTemplate" VALIDATE CONSTRAINT "BotPromptTemplate_botConfigId_tenantId_fkey";
ALTER TABLE "Conversation" VALIDATE CONSTRAINT "Conversation_botConfigId_tenantId_fkey";
ALTER TABLE "BotMessage" VALIDATE CONSTRAINT "BotMessage_conversationId_tenantId_fkey";
ALTER TABLE "MessageAttempt" VALIDATE CONSTRAINT "MessageAttempt_messageId_tenantId_fkey";
ALTER TABLE "WebhookDelivery" VALIDATE CONSTRAINT "WebhookDelivery_webhookId_tenantId_fkey";
ALTER TABLE "DeadLetterMessage" VALIDATE CONSTRAINT "DeadLetterMessage_messageId_tenantId_fkey";
ALTER TABLE "WhatsAppSession" VALIDATE CONSTRAINT "WhatsAppSession_connectionId_tenantId_fkey";
ALTER TABLE "ExternalVariable" VALIDATE CONSTRAINT "ExternalVariable_botConfigId_tenantId_fkey";
ALTER TABLE "WebhookMapping" VALIDATE CONSTRAINT "WebhookMapping_botConfigId_tenantId_fkey";
ALTER TABLE "ExternalDataEvent" VALIDATE CONSTRAINT "ExternalDataEvent_botConfigId_tenantId_fkey";
ALTER TABLE "WhatsAppContact" VALIDATE CONSTRAINT "WhatsAppContact_connectionId_tenantId_fkey";
ALTER TABLE "MutedContact" VALIDATE CONSTRAINT "MutedContact_botConfigId_tenantId_fkey";
ALTER TABLE "ExternalIntegration" VALIDATE CONSTRAINT "ExternalIntegration_botConfigId_tenantId_fkey";
ALTER TABLE "ToolDefinition" VALIDATE CONSTRAINT "ToolDefinition_botConfigId_tenantId_fkey";
ALTER TABLE "ToolInvocation" VALIDATE CONSTRAINT "ToolInvocation_toolDefinitionId_tenantId_fkey";
ALTER TABLE "ToolInvocation" VALIDATE CONSTRAINT "ToolInvocation_conversationId_tenantId_fkey";
ALTER TABLE "BotEscalationContact" VALIDATE CONSTRAINT "BotEscalationContact_botConfigId_tenantId_fkey";
ALTER TABLE "BotClaimRule" VALIDATE CONSTRAINT "BotClaimRule_botConfigId_tenantId_fkey";
ALTER TABLE "BotIntent" VALIDATE CONSTRAINT "BotIntent_botConfigId_tenantId_fkey";

RESET lock_timeout;
