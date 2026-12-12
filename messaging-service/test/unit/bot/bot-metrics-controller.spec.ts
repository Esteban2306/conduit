import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ApiAuthGuard } from 'src/auth/guards/api-auth.guard';
import { BotMetricsController } from 'src/bot/router/BotMetrics.controller';
import { ReplyMetricsService } from 'src/bot/router/reply-metrics.service';

describe('BotMetricsController', () => {
  it('exige autenticación (no es público)', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      BotMetricsController,
    ) as unknown[];
    expect(guards).toContain(ApiAuthGuard);
  });

  it('devuelve solo contadores del proceso', () => {
    const metrics = new ReplyMetricsService();
    metrics.increment('leaseLost');
    const out = new BotMetricsController(metrics).get();
    expect(out.scope).toBe('process');
    expect(out.counters.leaseLost).toBe(1);
    expect(Object.keys(out)).toEqual(['scope', 'timestamp', 'counters']);
  });
});
