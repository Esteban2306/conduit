import { Controller, Get, Logger } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { PrismaService } from 'src/shared/prisma.service';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from 'src/config';
import { RedisService } from 'src/shared/redis';
import { Public } from 'src/api/middlewares/auth';
import { ThrottledErrorLog } from 'src/shared/throttled-error-log';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);
  private readonly redisLog = new ThrottledErrorLog(
    this.logger,
    'Health: Redis',
  );
  private readonly dbLog = new ThrottledErrorLog(
    this.logger,
    'Health: base de datos',
  );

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
    // El healthcheck se sondea cada pocos segundos: un log por sondeo llenaría el registro.
    if (redisStatus.status === 'ok') this.redisLog.recovered();
    else this.redisLog.error(redisStatus.error ?? 'sin detalle');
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
      this.dbLog.recovered();
      return { status: 'ok' };
    } catch (error) {
      this.dbLog.error(error);
      return { status: 'error' };
    }
  }
}
