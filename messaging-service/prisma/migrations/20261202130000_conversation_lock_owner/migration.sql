-- Dueño del lock de turno por conversación (aditiva, nullable: el código anterior la ignora).
-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "lockOwner" TEXT;
