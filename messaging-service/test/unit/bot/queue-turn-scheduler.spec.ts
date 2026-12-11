import { ConfigService } from '@nestjs/config';
import { DelayedError } from 'bullmq';
import { MessageDebouncer } from 'src/bot/router/MessageDebouncer';
import { QueueTurnScheduler } from 'src/bot/router/QueueTurnScheduler';
import type { BotTurnJobData } from 'src/bot/router/QueueTurnScheduler';
import { BotTurnWorker, isBotTurnJobData } from 'src/bot/router/BotTurnWorker';
import type { TurnRef } from 'src/bot/router/turn-types';

type AddCall = {
  name: string;
  data: BotTurnJobData;
  opts: { jobId: string; delay: number };
};

const fakeQueue = {
  jobs: new Map<string, AddCall>(),
  failAdd: false,
  failRemove: false,
  add: jest.fn(),
  remove: jest.fn(),
  getJob: jest.fn(),
  on: jest.fn(),
  close: jest.fn().mockResolvedValue(undefined),
};

jest.mock('bullmq', () => ({
  ...jest.requireActual<typeof import('bullmq')>('bullmq'),
  Queue: jest.fn().mockImplementation(() => fakeQueue),
  Worker: jest.fn(),
}));

/** Redis en memoria con solo lo que usa el scheduler. */
class FakeRedis {
  store = new Map<string, string>();
  ttl = new Map<string, number>();
  down = false;
  failMultiSet = false;
  private guard<T>(value: T): Promise<T> {
    return this.down
      ? Promise.reject(new Error('redis caído'))
      : Promise.resolve(value);
  }
  getClient() {
    return {
      get: (k: string) => this.guard(this.store.get(k) ?? null),
      exists: (k: string) => this.guard(this.store.has(k) ? 1 : 0),
      pttl: (k: string) =>
        this.guard(this.store.has(k) ? (this.ttl.get(k) ?? -1) : -2),
      set: (k: string, v: string, _px: string, ttl: number, nx?: string) => {
        if (nx === 'NX' && this.store.has(k)) return this.guard(null);
        this.store.set(k, v);
        this.ttl.set(k, ttl);
        return this.guard('OK');
      },
      eval: (
        script: string,
        _n: number,
        k: string,
        id: string,
        ms?: string,
      ) => {
        if (this.store.get(k) !== id) return this.guard(0);
        if (script.includes('pexpire')) {
          this.ttl.set(k, Number(ms));
          return this.guard(1);
        }
        this.store.delete(k);
        this.ttl.delete(k);
        return this.guard(1);
      },
      multi: () => {
        const ops: Array<() => [Error | null, unknown]> = [];
        const chain = {
          get: (k: string) => (
            ops.push(() => [null, this.store.get(k) ?? null]),
            chain
          ),
          del: (k: string) => (
            ops.push(() => [null, this.store.delete(k)]),
            chain
          ),
          set: (k: string, v: string, _px?: string, ttl?: number) => (
            ops.push(() => {
              if (this.failMultiSet) return [new Error('SET falló'), null];
              this.store.set(k, v);
              if (ttl !== undefined) this.ttl.set(k, ttl);
              return [null, 'OK'];
            }),
            chain
          ),
          exec: () => this.guard(ops.map((op) => op())),
        };
        return chain;
      },
    };
  }
}

const REF: TurnRef = {
  conversationId: 'c1',
  connectionId: 'conn',
  botConfigId: 'bot',
  tenantId: 't',
};

function build(opts: { runner?: boolean } = {}) {
  fakeQueue.jobs.clear();
  fakeQueue.failAdd = false;
  fakeQueue.failRemove = false;
  fakeQueue.add.mockImplementation(
    (name: string, data: BotTurnJobData, opts: AddCall['opts']) => {
      if (fakeQueue.failAdd) return Promise.reject(new Error('cola caída'));
      fakeQueue.jobs.set(opts.jobId, { name, data, opts });
      return Promise.resolve();
    },
  );
  fakeQueue.getJob.mockImplementation((id: string) =>
    Promise.resolve(
      fakeQueue.jobs.has(id)
        ? { getState: () => Promise.resolve('delayed') }
        : null,
    ),
  );
  fakeQueue.remove.mockImplementation((id: string) => {
    if (fakeQueue.failRemove) return Promise.reject(new Error('job bloqueado'));
    fakeQueue.jobs.delete(id);
    return Promise.resolve(1);
  });
  const redis = new FakeRedis();
  const fallback = new MessageDebouncer();
  const fallbackRun = jest.fn().mockResolvedValue(undefined);
  const scheduler = new QueueTurnScheduler(
    new ConfigService({}),
    redis as never,
    fallback,
  );
  if (opts.runner !== false) scheduler.registerRunner(fallbackRun);
  return { scheduler, redis, fallback, fallbackRun };
}

describe('QueueTurnScheduler', () => {
  afterEach(() => jest.useRealTimers());

  it('reset agenda un job con solo ids y un puntero con hash (sin teléfono)', async () => {
    const { scheduler, redis } = build();
    scheduler.schedule('conn|573001234567', REF, 15_000, 'reset');
    await expect(scheduler.hasPending('conn|573001234567')).resolves.toBe(true);

    const [job] = [...fakeQueue.jobs.values()];
    expect(job.opts.delay).toBe(15_000);
    expect(job.opts.jobId).toMatch(/^bt-[0-9a-f-]{36}$/);
    expect(JSON.stringify(job.data)).not.toContain('573001234567');
    const [pointerKey] = [...redis.store.keys()];
    expect(pointerKey).not.toContain('573001234567');
    expect(redis.store.get(pointerKey)).toBe(job.opts.jobId);
  });

  it('reset reemplaza el job anterior: el puntero apunta al nuevo y el viejo se quita', async () => {
    const { scheduler, redis } = build();
    scheduler.schedule('k', REF, 1_000, 'reset');
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');

    expect(fakeQueue.jobs.size).toBe(1);
    const [job] = [...fakeQueue.jobs.values()];
    expect([...redis.store.values()]).toEqual([job.opts.jobId]);
  });

  it('si no se puede quitar el job viejo, queda descartable por no ser el del puntero', async () => {
    const { scheduler } = build();
    fakeQueue.failRemove = true;
    scheduler.schedule('k', REF, 1_000, 'reset');
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');

    expect(fakeQueue.jobs.size).toBe(2);
    const [oldJob, newJob] = [...fakeQueue.jobs.values()];
    await expect(
      scheduler.isCurrent(oldJob.data.ptr, oldJob.opts.jobId),
    ).resolves.toBe(false);
    await expect(
      scheduler.isCurrent(newJob.data.ptr, newJob.opts.jobId),
    ).resolves.toBe(true);
  });

  it('ifIdle no agenda si el chat ya tiene un turno en espera', async () => {
    const { scheduler } = build();
    scheduler.schedule('k', REF, 1_000, 'reset');
    scheduler.schedule('k', REF, 10, 'ifIdle');
    await scheduler.hasPending('k');
    expect(fakeQueue.jobs.size).toBe(1);
  });

  it('20 ifIdle simultáneos dejan un solo job', async () => {
    const { scheduler } = build();
    for (let i = 0; i < 20; i++) scheduler.schedule('k', REF, 1_000, 'ifIdle');
    await scheduler.hasPending('k');
    expect(fakeQueue.jobs.size).toBe(1);
  });

  it('ifIdle agenda tras consumir el puntero (el reintento desde dentro del turno sí agenda)', async () => {
    const { scheduler } = build();
    scheduler.schedule('k', REF, 1_000, 'ifIdle');
    await scheduler.hasPending('k');
    const [job] = [...fakeQueue.jobs.values()];

    await expect(scheduler.consume(job.data.ptr, job.opts.jobId)).resolves.toBe(
      true,
    );
    await expect(scheduler.hasPending('k')).resolves.toBe(false);
    scheduler.schedule('k', REF, 2_000, 'ifIdle');
    await expect(scheduler.hasPending('k')).resolves.toBe(true);
    expect(fakeQueue.jobs.size).toBe(2);
  });

  it('consume solo libera el puntero si es del mismo job', async () => {
    const { scheduler } = build();
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    const [job] = [...fakeQueue.jobs.values()];
    await expect(scheduler.consume(job.data.ptr, 'bt-otro')).resolves.toBe(
      false,
    );
    await expect(scheduler.hasPending('k')).resolves.toBe(true);
  });

  it('cancel borra el puntero y quita el job', async () => {
    const { scheduler } = build();
    scheduler.schedule('k', REF, 1_000, 'reset');
    scheduler.cancel('k');
    await expect(scheduler.hasPending('k')).resolves.toBe(false);
    expect(fakeQueue.jobs.size).toBe(0);
  });

  it('si Redis falla, cae al temporizador en memoria y el turno igual se ejecuta', async () => {
    jest.useFakeTimers();
    const { scheduler, redis, fallbackRun } = build();
    redis.down = true;
    scheduler.schedule('k', REF, 1_000, 'reset');
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(fallbackRun).toHaveBeenCalledWith(REF);
  });

  it('si falla la cola al agendar con ifIdle, libera el puntero y usa el respaldo', async () => {
    jest.useFakeTimers();
    const { scheduler, redis, fallbackRun } = build();
    fakeQueue.failAdd = true;
    scheduler.schedule('k', REF, 500, 'ifIdle');
    await jest.advanceTimersByTimeAsync(0);
    expect(redis.store.size).toBe(0);
    await jest.advanceTimersByTimeAsync(500);
    expect(fallbackRun).toHaveBeenCalledWith(REF);
  });

  it('una instancia nueva ve el puntero existente: la recuperación no duplica jobs', async () => {
    const first = build();
    first.scheduler.schedule('k', REF, 1_000, 'reset');
    await first.scheduler.hasPending('k');

    const fallback = new MessageDebouncer();
    const second = new QueueTurnScheduler(
      new ConfigService({}),
      first.redis as never,
      fallback,
    );
    second.schedule('k', REF, 1_000, 'ifIdle');
    await second.hasPending('k');
    expect(fakeQueue.jobs.size).toBe(1);
  });
});

describe('BotTurnWorker', () => {
  function workerWith(opts: { hasSession: boolean }) {
    const { scheduler } = build();
    const run = jest.fn().mockResolvedValue(undefined);
    scheduler.registerRunner(run);
    const channel = { hasSession: jest.fn().mockReturnValue(opts.hasSession) };
    const worker = new BotTurnWorker(
      new ConfigService({}),
      scheduler,
      channel as never,
    );
    return { scheduler, worker, run, channel };
  }

  async function scheduled(scheduler: QueueTurnScheduler) {
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    const [job] = [...fakeQueue.jobs.values()];
    const moveToDelayed = jest.fn().mockResolvedValue(undefined);
    return {
      job: {
        id: job.opts.jobId,
        data: job.data,
        timestamp: Date.now(),
        moveToDelayed,
      } as never,
      moveToDelayed,
      data: job.data,
    };
  }

  it('el caso feliz libera el puntero y ejecuta el turno con su referencia', async () => {
    const { scheduler, worker, run } = workerWith({ hasSession: true });
    const { job } = await scheduled(scheduler);
    await worker.process(job, 'tok');
    expect(run).toHaveBeenCalledWith(REF);
    await expect(scheduler.hasPending('k')).resolves.toBe(false);
  });

  it('descarta un job reemplazado: no ejecuta nada', async () => {
    const { scheduler, worker, run } = workerWith({ hasSession: true });
    const { job } = await scheduled(scheduler);
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    await worker.process(job, 'tok');
    expect(run).not.toHaveBeenCalled();
  });

  it('sin el socket de la conexión re-difiere el turno y no toca el puntero', async () => {
    const { scheduler, worker, run } = workerWith({ hasSession: false });
    const { job, moveToDelayed } = await scheduled(scheduler);
    await expect(worker.process(job, 'tok')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(moveToDelayed).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    await expect(scheduler.hasPending('k')).resolves.toBe(true);
  });

  it('con datos inválidos descarta el job sin fallar', async () => {
    const { worker, run } = workerWith({ hasSession: true });
    await worker.process({ id: 'x', data: { v: 2 } } as never, 'tok');
    expect(run).not.toHaveBeenCalled();
  });

  it('un turno agendado desde dentro del turno sí agenda (el puntero ya se liberó)', async () => {
    const { scheduler, worker } = workerWith({ hasSession: true });
    scheduler.registerRunner(async () => {
      scheduler.schedule('k', REF, 2_000, 'ifIdle');
      await scheduler.hasPending('k');
    });
    const { job } = await scheduled(scheduler);
    await worker.process(job, 'tok');
    await expect(scheduler.hasPending('k')).resolves.toBe(true);
    expect(fakeQueue.jobs.size).toBe(2);
  });

  it('isBotTurnJobData valida la forma del job', () => {
    expect(isBotTurnJobData({ v: 1, ptr: 'p', ...REF })).toBe(true);
    expect(isBotTurnJobData({ v: 1, ptr: 'p' })).toBe(false);
    expect(isBotTurnJobData(null)).toBe(false);
  });
});

describe('QueueTurnScheduler: robustez (revisión de 2b)', () => {
  afterEach(() => jest.useRealTimers());

  it('el puntero vive horas una vez que el job existe (un reinicio largo no pierde el turno)', async () => {
    const { scheduler, redis } = build();
    scheduler.schedule('a', REF, 15_000, 'ifIdle');
    scheduler.schedule('b', REF, 15_000, 'reset');
    await scheduler.hasPending('a');
    await scheduler.hasPending('b');
    expect([...redis.ttl.values()]).toHaveLength(2);
    for (const ttl of redis.ttl.values()) {
      expect(ttl).toBeGreaterThanOrEqual(6 * 60 * 60_000);
    }
  });

  it('ifIdle usa un TTL corto solo mientras el job aún no existe', async () => {
    const { scheduler, redis } = build();
    let ttlAtAdd = 0;
    fakeQueue.add.mockImplementationOnce(
      (_n: string, data: BotTurnJobData, opts: AddCall['opts']) => {
        ttlAtAdd = redis.ttl.get(data.ptr) ?? 0;
        fakeQueue.jobs.set(opts.jobId, { name: _n, data, opts });
        return Promise.resolve();
      },
    );
    scheduler.schedule('k', REF, 1_000, 'ifIdle');
    await scheduler.hasPending('k');
    expect(ttlAtAdd).toBeLessThanOrEqual(1_000 + 120_000);
  });

  it('extend alarga el puntero solo si sigue siendo del job', async () => {
    const { scheduler, redis } = build();
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    const [job] = [...fakeQueue.jobs.values()];
    await scheduler.extend(job.data.ptr, 'bt-otro', 5);
    expect(redis.ttl.get(job.data.ptr)).toBeGreaterThan(5);
    await scheduler.extend(job.data.ptr, job.opts.jobId, 5);
    expect(redis.ttl.get(job.data.ptr)).toBe(5);
  });

  it('si el SET del puntero falla dentro del MULTI, quita el job nuevo y usa el respaldo', async () => {
    jest.useFakeTimers();
    const { scheduler, redis, fallbackRun } = build();
    redis.failMultiSet = true;
    scheduler.schedule('k', REF, 1_000, 'reset');
    await jest.advanceTimersByTimeAsync(0);
    expect(fakeQueue.jobs.size).toBe(0);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(fallbackRun).toHaveBeenCalledTimes(1);
  });

  it('con Redis caído hasPending devuelve false y no lanza', async () => {
    const { scheduler, redis } = build();
    redis.down = true;
    await expect(scheduler.hasPending('k')).resolves.toBe(false);
  });

  it('cancel con Redis caído se recuerda localmente y el worker descarta el job anterior', async () => {
    const { scheduler, redis } = build();
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    const [job] = [...fakeQueue.jobs.values()];
    redis.down = true;
    scheduler.cancel('k');
    await new Promise((res) => setImmediate(res));
    await new Promise((res) => setImmediate(res));
    expect(scheduler.isCancelledLocally(job.data.ptr, Date.now() - 1_000)).toBe(
      true,
    );
    expect(scheduler.isCancelledLocally(job.data.ptr, Date.now() + 5_000)).toBe(
      false,
    );
  });
});

describe('BotTurnWorker: fallos de Redis y arranque', () => {
  function setup(opts: { hasSession?: boolean; runner?: boolean } = {}) {
    const { scheduler, redis } = build({ runner: opts.runner });
    const run = jest.fn().mockResolvedValue(undefined);
    if (opts.runner !== false) scheduler.registerRunner(run);
    const worker = new BotTurnWorker(new ConfigService({}), scheduler, {
      hasSession: () => opts.hasSession ?? true,
    } as never);
    return { scheduler, redis, worker, run };
  }

  async function pending(scheduler: QueueTurnScheduler) {
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    const [job] = [...fakeQueue.jobs.values()];
    const moveToDelayed = jest.fn().mockResolvedValue(undefined);
    return {
      job: {
        id: job.opts.jobId,
        data: job.data,
        timestamp: Date.now(),
        moveToDelayed,
      } as never,
      moveToDelayed,
    };
  }

  it('si Redis falla al comprobar el puntero, re-difiere sin fallar el job', async () => {
    const { scheduler, redis, worker, run } = setup();
    const { job, moveToDelayed } = await pending(scheduler);
    redis.down = true;
    await expect(worker.process(job, 'tok')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(moveToDelayed).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('si el ejecutor aún no está registrado, re-difiere y conserva el puntero', async () => {
    const { scheduler, worker, run } = setup({ runner: false });
    const { job, moveToDelayed } = await pending(scheduler);
    await expect(worker.process(job, 'tok')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(moveToDelayed).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    await expect(scheduler.hasPending('k')).resolves.toBe(true);
  });

  it('un re-diferido alarga la vida del puntero para no perder el turno', async () => {
    const { scheduler, redis, worker } = setup({ hasSession: false });
    const { job } = await pending(scheduler);
    const ptr = [...redis.store.keys()][0];
    redis.ttl.set(ptr, 1_000);
    await expect(worker.process(job, 'tok')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(redis.ttl.get(ptr)).toBeGreaterThanOrEqual(6 * 60 * 60_000);
  });

  it('descarta el job si el chat fue cancelado localmente después de crearse', async () => {
    const { scheduler, redis, worker, run } = setup();
    const { job } = await pending(scheduler);
    redis.down = true;
    scheduler.cancel('k');
    await new Promise((res) => setImmediate(res));
    await new Promise((res) => setImmediate(res));
    redis.down = false;
    (job as unknown as { timestamp: number }).timestamp = Date.now() - 5_000;
    await worker.process(job, 'tok');
    expect(run).not.toHaveBeenCalled();
  });
});

describe('QueueTurnScheduler: punteros huérfanos y cancelaciones (segunda revisión)', () => {
  afterEach(() => jest.useRealTimers());

  it('un puntero cuyo job ya no existe no cuenta como pendiente y ifIdle lo reclama', async () => {
    const { scheduler, redis } = build();
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    fakeQueue.jobs.clear(); // el job se perdió, el puntero (TTL largo) quedó
    expect(redis.store.size).toBe(1);

    await expect(scheduler.hasPending('k')).resolves.toBe(false);
    expect(redis.store.size).toBe(0);

    fakeQueue.jobs.clear();
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    fakeQueue.jobs.clear();
    scheduler.schedule('k', REF, 500, 'ifIdle');
    await scheduler.hasPending('k');
    expect(fakeQueue.jobs.size).toBe(1);
  });

  it('un puntero provisional (TTL corto, sin job todavía) se respeta', async () => {
    const { scheduler, redis } = build();
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    const [ptr] = [...redis.store.keys()];
    fakeQueue.jobs.clear();
    redis.ttl.set(ptr, 60_000);
    await expect(scheduler.hasPending('k')).resolves.toBe(true);
    expect(redis.store.size).toBe(1);
  });

  it('un puntero cuyo job ya falló o terminó se reclama', async () => {
    const { scheduler, redis } = build();
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    fakeQueue.getJob.mockResolvedValueOnce({
      getState: () => Promise.resolve('failed'),
    });
    await expect(scheduler.hasPending('k')).resolves.toBe(false);
    expect(redis.store.size).toBe(0);
  });

  it('cancel tras un agendado que cae al respaldo no deja temporizador activo', async () => {
    jest.useFakeTimers();
    const { scheduler, redis, fallbackRun } = build();
    redis.down = true;
    scheduler.schedule('k', REF, 1_000, 'reset');
    scheduler.cancel('k');
    await jest.advanceTimersByTimeAsync(5_000);
    expect(fallbackRun).not.toHaveBeenCalled();
  });

  it('requeue crea un job nuevo conservando el puntero del chat', async () => {
    const { scheduler, redis } = build();
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    const [job] = [...fakeQueue.jobs.values()];
    await scheduler.requeue(job.data, 5_000);
    const jobs = [...fakeQueue.jobs.values()];
    expect(jobs).toHaveLength(2);
    expect(redis.store.get(job.data.ptr)).toBe(jobs[1].opts.jobId);
  });
});

describe('BotTurnWorker: descartes que liberan el puntero y defer robusto', () => {
  function setup(opts: { hasSession?: boolean } = {}) {
    const { scheduler, redis } = build();
    const run = jest.fn().mockResolvedValue(undefined);
    scheduler.registerRunner(run);
    const worker = new BotTurnWorker(new ConfigService({}), scheduler, {
      hasSession: () => opts.hasSession ?? true,
    } as never);
    return { scheduler, redis, worker, run };
  }

  async function pending(
    scheduler: QueueTurnScheduler,
    moveToDelayed = jest.fn().mockResolvedValue(undefined),
  ) {
    scheduler.schedule('k', REF, 1_000, 'reset');
    await scheduler.hasPending('k');
    const [job] = [...fakeQueue.jobs.values()];
    return {
      job: {
        id: job.opts.jobId,
        data: job.data,
        timestamp: Date.now(),
        moveToDelayed,
      } as never,
      data: job.data,
    };
  }

  it('al descartar por cancelación local libera el puntero', async () => {
    const { scheduler, redis, worker, run } = setup();
    const { job } = await pending(scheduler);
    redis.down = true;
    scheduler.cancel('k');
    await new Promise((res) => setImmediate(res));
    await new Promise((res) => setImmediate(res));
    redis.down = false;
    (job as unknown as { timestamp: number }).timestamp = Date.now() - 5_000;
    await worker.process(job, 'tok');
    expect(run).not.toHaveBeenCalled();
    expect(redis.store.size).toBe(0);
  });

  it('si moveToDelayed falla, re-agenda como job nuevo en vez de perder el turno', async () => {
    const { scheduler, worker, run } = setup({ hasSession: false });
    const moveToDelayed = jest
      .fn()
      .mockRejectedValue(new Error('Missing lock'));
    const { job } = await pending(scheduler, moveToDelayed);
    await expect(worker.process(job, 'tok')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(fakeQueue.jobs.size).toBe(2);
    expect(run).not.toHaveBeenCalled();
  });

  it('un turno de más de 3 horas se descarta y libera el puntero', async () => {
    const { scheduler, redis, worker, run } = setup();
    const { job } = await pending(scheduler);
    (job as unknown as { timestamp: number }).timestamp =
      Date.now() - 4 * 60 * 60_000;
    await worker.process(job, 'tok');
    expect(run).not.toHaveBeenCalled();
    expect(redis.store.size).toBe(0);
  });
});
