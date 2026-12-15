-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "eventSequence" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "WebhookDelivery" ADD COLUMN     "eventId" TEXT,
ADD COLUMN     "redeliveries" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "WebhookEndpoint" ADD COLUMN     "includeContactData" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "payloadVersion" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "WhatsAppConnection" ADD COLUMN     "eventSequence" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "WebhookDelivery_webhookId_createdAt_idx" ON "WebhookDelivery"("webhookId", "createdAt");

-- CreateIndex
CREATE INDEX "WebhookDelivery_deliveredAt_failedAt_createdAt_idx" ON "WebhookDelivery"("deliveredAt", "failedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookDelivery_webhookId_eventId_key" ON "WebhookDelivery"("webhookId", "eventId");

