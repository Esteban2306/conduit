-- Scopes por API key. Las keys existentes quedan con 'admin' (acceso total):
-- ADD COLUMN ... DEFAULT rellena las filas actuales, así que nada cambia para
-- los consumidores. Esta migración debe aplicarse ANTES de desplegar el código
-- que lee la columna.

-- AlterTable
ALTER TABLE "ApiKey" ADD COLUMN     "scopes" TEXT[] DEFAULT ARRAY['admin']::TEXT[];
