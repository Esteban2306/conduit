import { HealthController } from 'src/api/health/health.controller';

function build(opts: {
  dbOk?: boolean;
  redisOk?: boolean;
  pending?: string[];
  whatsapp?: Array<{ status: string }>;
}) {
  const prisma = {
    $queryRaw:
      opts.dbOk === false
        ? jest
            .fn()
            .mockRejectedValue(
              new Error(
                'password authentication failed for user "x" host db.internal',
              ),
            )
        : jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    pendingMigrations: jest.fn().mockResolvedValue(opts.pending ?? []),
    whatsAppConnection: {
      groupBy: jest.fn().mockResolvedValue(
        (opts.whatsapp ?? []).map((g) => ({
          status: g.status,
          _count: { _all: 2 },
        })),
      ),
    },
  };
  const redis = {
    ping: jest
      .fn()
      .mockResolvedValue(
        opts.redisOk === false
          ? { status: 'error', error: 'connect ECONNREFUSED 10.0.0.9:6379' }
          : { status: 'ok', latencyMs: 1 },
      ),
  };
  return new HealthController(prisma as never, redis as never, {} as never);
}

describe('HealthController (público): no filtra detalle interno', () => {
  it('sano: solo estados', async () => {
    const body = await build({}).cheak();
    expect(body.status).toBe('ok');
    expect(Object.keys(body).sort()).toEqual([
      'service',
      'status',
      'timestamp',
    ]);
    expect(body.service.database).toEqual({ status: 'ok', migrations: 'ok' });
  });

  it('base de datos caída: no devuelve el mensaje del error', async () => {
    const body = await build({ dbOk: false }).cheak();
    expect(body.status).toBe('degraded');
    expect(JSON.stringify(body)).not.toMatch(/password|db\.internal/);
  });

  it('Redis caído: no devuelve host ni puerto', async () => {
    const body = await build({ redisOk: false }).cheak();
    expect(body.service.redis).toEqual({ status: 'error' });
    expect(JSON.stringify(body)).not.toMatch(/10\.0\.0\.9|ECONNREFUSED/);
  });

  it('migraciones pendientes: indica el estado sin nombrarlas', async () => {
    const body = await build({ pending: ['20261201_secreta'] }).cheak();
    expect(body.status).toBe('degraded');
    expect(body.service.database.migrations).toBe('pending');
    expect(JSON.stringify(body)).not.toContain('20261201_secreta');
  });

  it('WhatsApp en ERROR: degrada sin exponer conteos', async () => {
    const body = await build({ whatsapp: [{ status: 'ERROR' }] }).cheak();
    expect(body.status).toBe('degraded');
    expect(body.service.whatsapp).toEqual({ status: 'attention_required' });
  });
});
