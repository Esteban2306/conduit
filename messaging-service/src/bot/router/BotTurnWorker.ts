import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DelayedError, Job, Worker } from 'bullmq';
import { QUEUE_NAMES } from 'src/queue/queues';
import { closeWorkerGracefully } from 'src/queue/BullMQ/close-worker';
import { logWorkerConnectionErrors } from 'src/queue/BullMQ/worker-connection-log';
import { ChannelBridge } from './channel-bridge';
import type { BotTurnJobData, QueueTurnScheduler } from './QueueTurnScheduler';
import type { TurnRef } from './turn-types';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toRef(data: BotTurnJobData): TurnRef {
  return {
    conversationId: data.conversationId,
    connectionId: data.connectionId,
    botConfigId: data.botConfigId,
    tenantId: data.tenantId,
  };
}

/** Un turno agendado hace más que esto se descarta en vez de re-diferirse. */
const MAX_JOB_AGE_MS = 3 * 60 * 60_000;

/** Si esta instancia no tiene el socket de la conexión, el turno se re-difiere. */
const NO_SESSION_RETRY_MS = 5_000;

export function isBotTurnJobData(value: unknown): value is BotTurnJobData {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v.v === 1 &&
    typeof v.ptr === 'string' &&
    typeof v.conversationId === 'string' &&
    typeof v.connectionId === 'string' &&
    typeof v.botConfigId === 'string' &&
    typeof v.tenantId === 'string'
  );
}

/**
 * Ejecuta los turnos vencidos. Orden de las comprobaciones:
 *  1. ¿sigue siendo el último job del chat? Si no, se descarta (lo reemplazó
 *     un mensaje nuevo o un stop).
 *  2. ¿esta instancia tiene el socket? Si no, se re-difiere: la actividad del
 *     chat ("escribiendo", dueño activo) y las imágenes retenidas viven solo
 *     en la instancia del socket, y sin ellas el bot hablaría encima del dueño.
 *  3. Se libera el puntero (compare-and-delete) y recién entonces corre el
 *     turno, para que un reintento agendado desde dentro del turno sí agende.
 */
@Injectable()
export class BotTurnWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BotTurnWorker.name);
  private worker?: Worker<BotTurnJobData>;

  constructor(
    private readonly config: ConfigService,
    private readonly scheduler: QueueTurnScheduler,
    private readonly channel: ChannelBridge,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker<BotTurnJobData>(
      QUEUE_NAMES.BOT_TURNS,
      (job, token) => this.process(job, token),
      {
        connection: {
          host: this.config.get<string>('redis.host'),
          port: this.config.get<number>('redis.port'),
          password: this.config.get<string>('redis.password'),
        },
        // Un turno dura decenas de segundos (LLM): con poca concurrencia un
        // chat lento bloquearía a todos. La exclusión por chat es el lock en DB.
        concurrency: this.config.get<number>('botTurns.concurrency') ?? 20,
      },
    );
    logWorkerConnectionErrors(this.worker, this.logger, 'bot-turns');
    this.worker.on('failed', (job, error) => {
      this.logger.error(`Turno ${job?.id ?? '?'} falló: ${describe(error)}`);
      // El puntero de un job fallido no debe bloquear los reintentos del chat.
      if (job?.id && isBotTurnJobData(job.data)) {
        const { ptr } = job.data;
        const id = job.id;
        void this.scheduler.consume(ptr, id).catch(() =>
          // Un parpadeo de Redis justo ahora dejaría el puntero horas: un reintento.
          setTimeout(() => {
            void this.scheduler.consume(ptr, id).catch(() => undefined);
          }, 2_000),
        );
      }
    });
  }

  async process(job: Job<BotTurnJobData>, token?: string): Promise<void> {
    if (!isBotTurnJobData(job.data)) {
      this.logger.warn(
        `Job de turno ${job.id ?? '?'} con datos inválidos: se descarta.`,
      );
      return;
    }
    const data = job.data;
    const jobId = job.id ?? '';

    // Un turno que lleva horas re-difiriéndose (la conexión no vuelve) no
    // debe vivir para siempre ni mantener el puntero: lo recupera
    // el barrido (`sweepPending`) o `recoverPending` al reconectar.
    if (Date.now() - job.timestamp > MAX_JOB_AGE_MS) {
      this.logger.warn(`Turno ${jobId} demasiado antiguo: se descarta.`);
      await this.scheduler.consume(data.ptr, jobId).catch(() => undefined);
      return;
    }

    // Un stop que Redis no pudo aplicar: el bot no debe hablar encima del equipo.
    if (this.scheduler.isCancelledLocally(data.ptr, job.timestamp)) {
      this.logger.debug(`Turno ${jobId} cancelado localmente: se descarta.`);
      // Sin liberar el puntero, bloquearía los reintentos del chat horas.
      await this.scheduler.consume(data.ptr, jobId).catch(() => undefined);
      return;
    }

    let current: boolean;
    try {
      current = await this.scheduler.isCurrent(data.ptr, jobId);
    } catch (error) {
      return this.defer(job, token, `Redis no disponible (${describe(error)})`);
    }
    if (!current) {
      this.logger.debug(`Turno ${jobId} reemplazado o cancelado: se descarta.`);
      return;
    }

    if (!this.channel.hasSession(data.connectionId)) {
      return this.defer(
        job,
        token,
        `esta instancia no tiene el socket de ${data.connectionId}`,
      );
    }
    if (!this.scheduler.hasRunner()) {
      return this.defer(job, token, 'el ejecutor de turnos aún no está listo');
    }

    let consumed: boolean;
    try {
      consumed = await this.scheduler.consume(data.ptr, jobId);
    } catch (error) {
      return this.defer(job, token, `Redis no disponible (${describe(error)})`);
    }
    if (!consumed) return;

    // A partir de aquí el puntero ya está libre: si el proceso muere antes de
    // terminar, el job stalled se descarta (igual que perder un temporizador).
    await this.scheduler.runRef(toRef(data));
  }

  /** Vuelve a agendar este mismo job unos segundos después, sin fallarlo. */
  private async defer(
    job: Job<BotTurnJobData>,
    token: string | undefined,
    reason: string,
  ): Promise<never> {
    this.logger.debug(`Se re-difiere el turno ${job.id ?? '?'}: ${reason}.`);
    if (isBotTurnJobData(job.data) && job.id) {
      // Que un re-diferido largo no deje expirar el puntero y pierda el turno.
      await this.scheduler.extend(job.data.ptr, job.id).catch(() => undefined);
    }
    try {
      await job.moveToDelayed(Date.now() + NO_SESSION_RETRY_MS, token);
    } catch (error) {
      // Si no se pudo re-diferir (p. ej. Redis intermitente), se re-agenda como
      // job nuevo para no perder el turno; si tampoco se puede, falla el job.
      if (!isBotTurnJobData(job.data)) throw error;
      await this.scheduler.requeue(job.data, job.id ?? '', NO_SESSION_RETRY_MS);
    }
    throw new DelayedError();
  }

  async onModuleDestroy(): Promise<void> {
    await closeWorkerGracefully(this.worker, 10_000);
  }
}
