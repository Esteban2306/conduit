import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { RedisService } from 'src/shared/redis';
import { QUEUE_NAMES, botTurnJobId } from 'src/queue/queues';
import { MessageDebouncer } from './MessageDebouncer';
import type { ScheduleMode, TurnScheduler } from './turn-scheduler';
import type { TurnRef } from './turn-types';

/** Datos de un job de turno: solo ids y la clave del puntero. Nunca el teléfono. */
export interface BotTurnJobData extends TurnRef {
  v: 1;
  /** Clave Redis del puntero "último job" del chat (lleva un hash, no el chat). */
  ptr: string;
}

/** Más que esto sin respuesta de Redis se trata como caída y se usa el respaldo. */
const REDIS_TIMEOUT_MS = 3_000;
/**
 * Mientras se decide (SET NX) y antes de que el job exista, el puntero vive
 * poco: si el proceso muere en medio, el chat no queda bloqueado mucho.
 */
const CLAIM_GRACE_MS = 120_000;
/**
 * Una vez que el job existe, el puntero vive horas: solo limpia un job
 * realmente perdido. Con un TTL corto, un reinicio largo o un socket que tarda
 * en volver harían que el worker descarte turnos legítimos (el puntero
 * expirado se lee como "reemplazado").
 */
export const POINTER_TTL_AFTER_MS = 6 * 60 * 60_000;
/** Un puntero con menos TTL que esto se trata como provisional y no se reclama. */
const PROVISIONAL_MAX_MS = 2 * 60 * 60_000;
/** Cuánto se recuerda una cancelación que no se pudo aplicar en Redis. */
const LOCAL_CANCEL_MS = 10 * 60_000;

const COMPARE_AND_DELETE = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end`;

const COMPARE_AND_SET = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  redis.call('set', KEYS[1], ARGV[2], 'PX', ARGV[3])
  return 1
else
  return 0
end`;

const COMPARE_AND_PEXPIRE = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
else
  return 0
end`;

function withTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('Redis no respondió a tiempo')),
      REDIS_TIMEOUT_MS,
    );
  });
  return Promise.race([operation, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Turnos del bot como jobs diferidos de BullMQ: un reinicio ya no pierde la
 * espera. La verdad de "este chat tiene un turno en espera" es un puntero en
 * Redis (`chat → id del último job`):
 *  - `reset` crea un job nuevo y mueve el puntero; el job anterior, si no se
 *    pudo quitar, se descarta solo porque ya no es el del puntero.
 *  - `ifIdle` decide con `SET NX` atómico, nunca con memoria local.
 *  - El worker borra el puntero (compare-and-delete) ANTES de ejecutar el
 *    turno, para que un `ifIdle` lanzado desde dentro del turno sí agende.
 * Si Redis falla, se cae al temporizador en memoria (MessageDebouncer).
 */
@Injectable()
export class QueueTurnScheduler implements TurnScheduler, OnModuleDestroy {
  private readonly logger = new Logger(QueueTurnScheduler.name);
  private readonly queue: Queue<BotTurnJobData>;
  private readonly chains = new Map<string, Promise<void>>();
  private readonly pointerSecret: string | undefined;
  /** Cancelaciones que Redis no pudo aplicar: el worker descarta los jobs anteriores. */
  private readonly cancelledLocally = new Map<string, number>();
  /** Se incrementa en cada cancel: un agendado en vuelo que falla no debe resucitar el respaldo. */
  private readonly cancelEpoch = new Map<string, number>();
  private runner: ((ref: TurnRef) => Promise<void>) | null = null;
  private lastQueueErrorLog = 0;

  constructor(
    config: ConfigService,
    private readonly redis: RedisService,
    private readonly fallback: MessageDebouncer,
  ) {
    this.pointerSecret = config.get<string>('webhook.encryptionKey');
    this.queue = new Queue<BotTurnJobData>(QUEUE_NAMES.BOT_TURNS, {
      connection: {
        host: config.get<string>('redis.host'),
        port: config.get<number>('redis.port'),
        password: config.get<string>('redis.password'),
      },
      defaultJobOptions: {
        // Igual que con los temporizadores: un turno que falla se registra y
        // no se reintenta solo (las herramientas con efectos no son idempotentes).
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: { count: 200 },
      },
    });
    this.queue.on('error', (error) => {
      if (Date.now() - this.lastQueueErrorLog < 60_000) return;
      this.lastQueueErrorLog = Date.now();
      this.logger.warn(`Cola de turnos: ${error.message}`);
    });
  }

  registerRunner(run: (ref: TurnRef) => Promise<void>): void {
    this.runner = run;
    this.fallback.registerRunner(run);
  }

  hasRunner(): boolean {
    return this.runner !== null;
  }

  /** El worker ejecuta el turno a través del mismo ejecutor que usa el respaldo. */
  async runRef(ref: TurnRef): Promise<void> {
    if (!this.runner) throw new Error('Sin ejecutor de turnos registrado');
    await this.runner(ref);
  }

  schedule(
    key: string,
    ref: TurnRef,
    delayMs: number,
    mode: ScheduleMode,
  ): void {
    this.serialize(key, () => this.doSchedule(key, ref, delayMs, mode));
  }

  async hasPending(key: string): Promise<boolean> {
    await this.chains.get(key);
    if (await this.fallback.hasPending(key)) return true;
    try {
      const ptr = this.pointerKey(key);
      const exists = await withTimeout(this.redis.getClient().exists(ptr));
      if (exists !== 1) return false;
      // Un puntero cuyo job ya no existe no es un turno pendiente.
      return !(await this.reclaimIfOrphan(ptr));
    } catch {
      return false;
    }
  }

  cancel(key: string): void {
    this.cancelEpoch.set(key, (this.cancelEpoch.get(key) ?? 0) + 1);
    this.fallback.cancel(key);
    this.sweepCancelled();
    const ptr = this.pointerKey(key);
    this.serialize(key, async () => {
      // Un agendado anterior pudo caer al respaldo después del cancel síncrono.
      this.fallback.cancel(key);
      try {
        const result = await withTimeout(
          this.redis.getClient().multi().get(ptr).del(ptr).exec(),
        );
        this.assertNoErrors(result);
        const old = result?.[0]?.[1];
        if (typeof old === 'string') await this.removeJob(old);
      } catch (error) {
        // Sin Redis no se puede borrar el puntero: se recuerda aquí para que el
        // worker descarte los jobs anteriores. Un humano ya respondió y el bot
        // no debe hablar encima.
        this.cancelledLocally.set(ptr, Date.now());
        this.logger.warn(
          `No se pudo cancelar el turno en Redis; se descartará al ejecutarse: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    });
  }

  /** ¿Se canceló este chat (sin poder avisar a Redis) después de crearse el job? */
  isCancelledLocally(ptr: string, jobCreatedAtMs: number): boolean {
    const cancelledAt = this.cancelledLocally.get(ptr);
    if (cancelledAt === undefined) return false;
    if (Date.now() - cancelledAt > LOCAL_CANCEL_MS) {
      this.cancelledLocally.delete(ptr);
      return false;
    }
    return jobCreatedAtMs <= cancelledAt;
  }

  /** ¿Sigue siendo `jobId` el último job del chat? (si no, fue reemplazado o cancelado) */
  async isCurrent(ptr: string, jobId: string): Promise<boolean> {
    const current = await withTimeout(this.redis.getClient().get(ptr));
    return current === jobId;
  }

  /** Compare-and-delete: true si el puntero era de `jobId` y quedó libre. */
  async consume(ptr: string, jobId: string): Promise<boolean> {
    const deleted = await withTimeout(
      this.redis.getClient().eval(COMPARE_AND_DELETE, 1, ptr, jobId),
    );
    return deleted === 1;
  }

  /** Alarga la vida del puntero si sigue siendo de `jobId` (re-diferidos largos). */
  async extend(
    ptr: string,
    jobId: string,
    ttlMs = POINTER_TTL_AFTER_MS,
  ): Promise<void> {
    await withTimeout(
      this.redis
        .getClient()
        .eval(COMPARE_AND_PEXPIRE, 1, ptr, jobId, String(Math.ceil(ttlMs))),
    );
  }

  /**
   * Un puntero con TTL largo es de un job ya creado. Si ese job no existe (o
   * terminó), el puntero quedó huérfano y bloquearía `ifIdle`, los acuses y la
   * recuperación hasta 6 h: se libera. Un puntero provisional (TTL corto, entre
   * el SET NX y el add) se respeta.
   * Devuelve true si estaba huérfano y se liberó.
   */
  private async reclaimIfOrphan(ptr: string): Promise<boolean> {
    try {
      const client = this.redis.getClient();
      const holder = await withTimeout(client.get(ptr));
      if (!holder) return false;
      const ttl = await withTimeout(client.pttl(ptr));
      // -2: ya no existe. Con TTL corto es provisional (ifIdle entre el SET NX
      // y el add, o a punto de expirar): se respeta. Un puntero con job se
      // crea con 6 h o más, y los turnos no esperan más de ~70 min, así que
      // mientras el job exista su TTL restante sigue por encima de este umbral.
      if (ttl === -2 || (ttl >= 0 && ttl <= PROVISIONAL_MAX_MS)) return false;
      const job = await withTimeout(this.queue.getJob(holder));
      const state = job ? await withTimeout(job.getState()) : 'unknown';
      if (state !== 'unknown' && state !== 'completed' && state !== 'failed') {
        return false;
      }
      this.logger.warn(
        `Puntero de turno huérfano (job ${holder} ${state}): se libera.`,
      );
      return await this.consume(ptr, holder);
    } catch {
      return false;
    }
  }

  private sweepCancelled(): void {
    const now = Date.now();
    for (const [ptr, at] of this.cancelledLocally) {
      if (now - at > LOCAL_CANCEL_MS) this.cancelledLocally.delete(ptr);
    }
  }

  /**
   * Re-agenda un job existente conservando su puntero (el worker no conoce la
   * clave del chat). El puntero solo se mueve si sigue siendo de `oldJobId`:
   * si mientras tanto llegó un reset o un cancel, ese gana y el job nuevo se
   * quita (no resucita un turno cancelado ni descarta un lote más reciente).
   * Devuelve true si el turno quedó re-agendado.
   */
  async requeue(
    data: BotTurnJobData,
    oldJobId: string,
    delayMs: number,
  ): Promise<boolean> {
    const delay = Math.ceil(delayMs);
    const jobId = botTurnJobId(randomUUID());
    await withTimeout(this.queue.add('turn', data, { jobId, delay }));
    try {
      const moved = await withTimeout(
        this.redis
          .getClient()
          .eval(
            COMPARE_AND_SET,
            1,
            data.ptr,
            oldJobId,
            jobId,
            String(delay + POINTER_TTL_AFTER_MS),
          ),
      );
      if (moved === 1) return true;
    } catch (error) {
      await this.removeJob(jobId);
      throw error;
    }
    await this.removeJob(jobId);
    return false;
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close().catch(() => undefined);
  }

  private async doSchedule(
    key: string,
    ref: TurnRef,
    delayMs: number,
    requestedMode: ScheduleMode,
  ): Promise<void> {
    let addedJobId: string | null = null;
    const epoch = this.cancelEpoch.get(key) ?? 0;
    let mode = requestedMode;
    const ptr = this.pointerKey(key);
    try {
      if (mode === 'ifIdle' && (await this.fallback.hasPending(key))) return;
      // Un turno cancelado en memoria (Redis caído al cancelar) sigue en el
      // puntero pero ya no cuenta: el chat está libre y se reemplaza.
      if (mode === 'ifIdle' && this.cancelledLocally.has(ptr)) mode = 'reset';
      const jobId = botTurnJobId(randomUUID());
      const delay = Math.ceil(delayMs);
      const longTtl = delay + POINTER_TTL_AFTER_MS;
      const data: BotTurnJobData = { v: 1, ptr, ...ref };
      const client = this.redis.getClient();

      if (mode === 'ifIdle') {
        const claim = () =>
          withTimeout(
            client.set(ptr, jobId, 'PX', delay + CLAIM_GRACE_MS, 'NX'),
          );
        let claimed = await claim();
        if (claimed !== 'OK' && (await this.reclaimIfOrphan(ptr))) {
          claimed = await claim();
        }
        if (claimed !== 'OK') return;
        try {
          await withTimeout(this.queue.add('turn', data, { jobId, delay }));
        } catch (error) {
          await this.consume(ptr, jobId).catch(() => undefined);
          throw error;
        }
        // El job ya existe: el puntero deja de ser provisional.
        await this.extend(ptr, jobId, longTtl).catch((error: unknown) =>
          this.logger.warn(
            `No se pudo alargar el puntero del turno ${jobId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
        );
        this.cancelledLocally.delete(ptr);
        return;
      }

      // reset: primero el job y después el puntero. Si el proceso muere en
      // medio, el job viejo sigue siendo el del puntero y contesta igual.
      await withTimeout(this.queue.add('turn', data, { jobId, delay }));
      addedJobId = jobId;
      const result = await withTimeout(
        client.multi().get(ptr).set(ptr, jobId, 'PX', longTtl).exec(),
      );
      this.assertNoErrors(result);
      // El puntero ya es de un job posterior al cancel: la marca local sobra
      // (y por milisegundos iguales podría descartar este job legítimo).
      this.cancelledLocally.delete(ptr);
      this.fallback.cancel(key);
      const old = result?.[0]?.[1];
      if (typeof old === 'string' && old !== jobId) await this.removeJob(old);
    } catch (error) {
      // El job recién añadido no es el del puntero: se quita para que el
      // respaldo local no duplique el turno.
      if (addedJobId) {
        await this.removeJob(addedJobId);
        // Si el MULTI llegó a aplicarse y solo se perdió la respuesta, el
        // puntero apunta al job que acabamos de quitar: se libera si es nuestro.
        await this.consume(ptr, addedJobId).catch(() => undefined);
      }
      this.logger.warn(
        `Redis no disponible para agendar el turno; se usa el temporizador local: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      // Si hubo un cancel mientras tanto, el respaldo no debe resucitar el turno.
      if ((this.cancelEpoch.get(key) ?? 0) === epoch) {
        // Un reset sustituye al turno anterior: si ese job sigue en la cola
        // (no pudimos mover el puntero), se marca para que se descarte y solo
        // corra el temporizador local. Con ifIdle no sabemos si hay algo
        // pendiente: se prefiere un turno duplicado (el segundo no encuentra
        // nada pendiente en la base) a perder uno.
        if (mode === 'reset') this.cancelledLocally.set(ptr, Date.now());
        this.fallback.schedule(key, ref, delayMs, mode);
      }
    }
  }

  private async removeJob(jobId: string): Promise<void> {
    try {
      await withTimeout(this.queue.remove(jobId));
    } catch {
      // Un job activo o bloqueado no se puede quitar: ya no es el del puntero
      // y el worker lo descarta al arrancar.
    }
  }

  /** Las operaciones de un mismo chat se ejecutan en el orden en que se pidieron. */
  private serialize(key: string, operation: () => Promise<void>): void {
    const previous = this.chains.get(key) ?? Promise.resolve();
    const next = previous
      .then(operation)
      .catch((error: unknown) =>
        this.logger.warn(
          `Operación de turno fallida: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    this.chains.set(key, next);
    void next.finally(() => {
      if (this.chains.get(key) === next) this.chains.delete(key);
    });
  }

  /** `multi().exec()` no lanza por el error de un comando: viene en cada resultado. */
  private assertNoErrors(result: Array<[Error | null, unknown]> | null): void {
    const failed = result?.find(([error]) => error !== null);
    if (failed?.[0]) throw failed[0];
  }

  /**
   * El hash evita guardar el teléfono en la clave. Con secreto es un HMAC (no
   * se puede adivinar probando números); sin él, un SHA-256, que solo
   * seudonimiza: el espacio de teléfonos es pequeño.
   */
  private pointerKey(sessionKey: string): string {
    const hash = this.pointerSecret
      ? createHmac('sha256', this.pointerSecret)
          .update(`turnptr:${sessionKey}`)
          .digest('hex')
      : createHash('sha256').update(sessionKey).digest('hex');
    return `conduit:${process.env.NODE_ENV ?? 'dev'}:turnptr:${hash.slice(0, 32)}`;
  }
}
