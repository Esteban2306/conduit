-- AlterTable
ALTER TABLE "ToolDefinition" ADD COLUMN     "confirmationPath" TEXT,
ADD COLUMN     "effectMode" "IntentMode" NOT NULL DEFAULT 'OFF';
