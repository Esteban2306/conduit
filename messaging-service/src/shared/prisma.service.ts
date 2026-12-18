import {
  Injectable,
  ServiceUnavailableException,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { migrationsOnDisk, pendingMigrations } from './pending-migrations';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy, OnApplicationBootstrap
{
  private readonly migrationLogger = new Logger('Migraciones');

  async onModuleInit() {
    await this.$connect();
  }

  async onApplicationBootstrap() {
    const pending = await this.pendingMigrations();
    if (pending.length > 0) {
      this.migrationLogger.error(
        `Hay ${pending.length} migración(es) sin aplicar en esta base de datos: ${pending.join(', ')}. ` +
          `Hasta aplicarlas, las consultas que usen las tablas o columnas nuevas fallarán. Ejecuta: npx prisma migrate deploy`,
      );
    }
  }

  private schemaCheck: { at: number; pending: string[] } | null = null;
  private static readonly SCHEMA_CHECK_TTL_MS = 5_000;

  /**
   * La base debe tener todas las migraciones del código antes de abrir una
   * sesión de WhatsApp: con columnas que faltan, las credenciales no se
   * guardan, el emparejamiento nunca termina y el QR queda "conectando".
   */
  async assertSchemaCurrent(): Promise<void> {
    const now = Date.now();
    if (
      !this.schemaCheck ||
      now - this.schemaCheck.at > PrismaService.SCHEMA_CHECK_TTL_MS
    ) {
      this.schemaCheck = { at: now, pending: await this.pendingMigrations() };
    }
    if (this.schemaCheck.pending.length > 0) {
      throw new ServiceUnavailableException(
        `La base de datos tiene ${this.schemaCheck.pending.length} migración(es) sin aplicar (${this.schemaCheck.pending.join(', ')}). ` +
          'No se abre WhatsApp hasta aplicarlas: ejecuta `npx prisma migrate deploy` y vuelve a conectar.',
      );
    }
  }

  async pendingMigrations(): Promise<string[]> {
    try {
      const rows = await this.$queryRaw<Array<{ migration_name: string }>>`
        SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL
      `;
      return pendingMigrations({
        applied: rows.map((r) => r.migration_name),
        onDisk: migrationsOnDisk(),
      });
    } catch {
      return [];
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
