import { Controller, Get, Logger } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { PrismaService } from 'src/shared/prisma.service';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from 'src/config';
import { RedisService } from 'src/shared/redis';
import { Public } from '../middlewares/auth';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly configService: ConfigService<AppConfig>,
  ) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'Check the health of the microservice and its dependencises',
  })
  async cheak() {
    const [dbStatus, redisStatus] = await Promise.all([
      this.checkDatabase(),
      this.redis.ping(),
    ]);
    const whatsapp =
      dbStatus.status === 'ok' ? await this.checkWhatsApp() : null;
    const pending =
      dbStatus.status === 'ok' ? await this.prisma.pendingMigrations() : [];
    if (redisStatus.status !== 'ok') {
      this.logger.warn(`Health: Redis ${redisStatus.error ?? 'sin detalle'}`);
    }
    if (pending.length > 0) {
      this.logger.warn(`Health: migraciones pendientes ${pending.join(', ')}`);
    }
    const allHealthy =
      dbStatus.status === 'ok' &&
      pending.length === 0 &&
      redisStatus.status === 'ok' &&
      whatsapp?.status === 'ok';

    // Público: solo estados. El detalle (nombres de migraciones, mensajes de
    // error, versión, entorno) queda en el log, no en la respuesta.
    return {
      status: allHealthy ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      service: {
        database: {
          status: dbStatus.status,
          migrations: pending.length === 0 ? 'ok' : 'pending',
        },
        redis: { status: redisStatus.status },
        whatsapp: whatsapp ? { status: whatsapp.status } : null,
      },
    };
  }

  /**
   * Resumen agregado (sin ids ni números: el endpoint es público). Se
   * degrada si alguna conexión cayó en ERROR/BANNED, que es cuando se
   * requiere intervención humana (QR nuevo o número bloqueado).
   */
  private async checkWhatsApp() {
    const groups = await this.prisma.whatsAppConnection.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const counts: Record<string, number> = {};
    for (const group of groups) counts[group.status] = group._count._all;

    const needsAttention = (counts.ERROR ?? 0) + (counts.BANNED ?? 0);
    return { status: needsAttention > 0 ? 'attention_required' : 'ok' };
  }

  private async checkDatabase(): Promise<{ status: string }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: 'ok' };
    } catch (error) {
      this.logger.warn(
        `Health: base de datos ${error instanceof Error ? error.message : 'error desconocido'}`,
      );
      return { status: 'error' };
    }
  }
}
