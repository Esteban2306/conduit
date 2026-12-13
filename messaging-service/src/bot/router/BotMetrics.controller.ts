import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireScope } from 'src/auth/api/api-key-scopes';
import { ApiAuthGuard } from 'src/auth/guards/api-auth.guard';
import { ReplyMetricsService } from './reply-metrics.service';

/**
 * Contadores del bot desde que arrancó este proceso (takeover, lease, colas,
 * envíos descartados…). Autenticado y sin datos de clientas: solo conteos.
 * Con varias instancias cada una responde sus propios contadores.
 */
@UseGuards(ApiAuthGuard)
@RequireScope('bot:admin')
@ApiTags('Bot metrics')
@Controller('bot/metrics')
export class BotMetricsController {
  constructor(private readonly metrics: ReplyMetricsService) {}

  @Get()
  @ApiOperation({ summary: 'Contadores operativos del bot (este proceso)' })
  get() {
    return {
      scope: 'process',
      timestamp: new Date().toISOString(),
      counters: this.metrics.snapshot(),
    };
  }
}
