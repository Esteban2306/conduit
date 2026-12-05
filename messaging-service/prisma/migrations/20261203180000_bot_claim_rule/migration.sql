-- CreateTable
CREATE TABLE "BotClaimRule" (
    "id" TEXT NOT NULL,
    "botConfigId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "mode" "IntentMode" NOT NULL DEFAULT 'SHADOW',
    "priority" INTEGER NOT NULL DEFAULT 100,
    "claimPatterns" JSONB NOT NULL DEFAULT '[]',
    "denyPatterns" JSONB NOT NULL DEFAULT '[]',
    "ignoreQuestions" BOOLEAN NOT NULL DEFAULT true,
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "remedy" JSONB NOT NULL DEFAULT '{"onExhausted":"REPLACE"}',
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BotClaimRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BotClaimRule_botConfigId_key_key" ON "BotClaimRule"("botConfigId", "key");

-- AddForeignKey
ALTER TABLE "BotClaimRule" ADD CONSTRAINT "BotClaimRule_botConfigId_fkey" FOREIGN KEY ("botConfigId") REFERENCES "BotConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

