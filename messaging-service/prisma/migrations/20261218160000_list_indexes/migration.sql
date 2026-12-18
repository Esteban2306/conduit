-- C3.6: los listados paginan con skip/take y ordenan por estas columnas.
-- Message: where tenantId, orden scheduledAt. Conversation: where botConfigId, orden lastMessageAt desc.
CREATE INDEX IF NOT EXISTS "Message_tenantId_scheduledAt_idx" ON "Message"("tenantId", "scheduledAt");
CREATE INDEX IF NOT EXISTS "Conversation_botConfigId_lastMessageAt_idx" ON "Conversation"("botConfigId", "lastMessageAt");
