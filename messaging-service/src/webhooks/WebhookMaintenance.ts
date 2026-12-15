import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/shared/prisma.service';
import { QUEUE_NAMES } from 'src/queue/queues';
import type { WebhookDeliveryJob } from './WebhookDispatcher';
import { DOMAIN_EVENTS } from './webhook-events';
import { deliveryJobId } from './webhook-jobs';

const SWEEP_EVERY_MS = 60_000;
/** Margen para que el encolado normal haya ocurrido. */
const SWEEP_MIN_AGE_MS = 2 * 60_000;
/** Más viejas que esto no se reenvían solas: queda el reenvío manual. */
const SWEEP_MAX_AGE_MS = 24 * 60 * 60_000;
const SWEEP_BATCH = 200;
const PURGE_EVERY_SWEEPS = 60;
export const CONTACT_PAYLOAD_RETENTION_MS = 30 * 24 * 60 * 60_000;

/**
 * Cuidado de las entregas: vuelve a encolar las que quedaron en la base sin
 * job (el proceso cayó o Redis no estaba) y borra los cuerpos antiguos que
 * llevan datos de contacto.
 */
@Injectable()
export class WebhookMaintenance implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebhookMaintenance.name);
  private timer: NodeJS.Timeout | undefined;
  private sweeps = 0;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUE_NAMES.WEBHOOKS)
    private readonly queue: Queue<WebhookDeliveryJob>,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.requeuePending();
      if (this.sweeps++ % PURGE_EVERY_SWEEPS === 0) {
        await this.purgeContactPayloads();
      }
    } catch (error) {
      this.logger.warn(
        `No se pudo revisar las entregas de webhooks: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  async requeuePending(now: number = Date.now()): Promise<number> {
    const pending = await this.prisma.webhookDelivery.findMany({
      where: {
        deliveredAt: null,
        failedAt: null,
        // Solo filas de este código: las anteriores podrían ser avisos ya viejos.
        eventId: { not: null },
        createdAt: {
          lt: new Date(now - SWEEP_MIN_AGE_MS),
          gt: new Date(now - SWEEP_MAX_AGE_MS),
        },
        webhook: { isActive: true },
      },
      select: { id: true, redeliveries: true },
      // Las recientes primero: las que ya tienen job no tapan a las huérfanas.
      orderBy: { createdAt: 'desc' },
      take: SWEEP_BATCH,
    });
    let queued = 0;
    for (const delivery of pending) {
      const jobId = deliveryJobId(delivery.id, delivery.redeliveries);
      const job = await this.queue.getJob(jobId);
      if (!job) {
        await this.queue.add('deliver', { deliveryId: delivery.id }, { jobId });
        queued++;
      } else if ((await job.getState()) === 'failed') {
        // Se agotó pero no quedó anotado: se anota para no revisarla más.
        await this.prisma.webhookDelivery.updateMany({
          where: { id: delivery.id, deliveredAt: null },
          data: { failedAt: new Date(now) },
        });
      }
    }
    return queued;
  }

  async purgeContactPayloads(now: number = Date.now()): Promise<number> {
    const { count } = await this.prisma.webhookDelivery.updateMany({
      where: {
        eventType: { in: [...DOMAIN_EVENTS] },
        createdAt: { lt: new Date(now - CONTACT_PAYLOAD_RETENTION_MS) },
        payload: { not: Prisma.DbNull },
      },
      // La respuesta también: un receptor puede devolver el cuerpo recibido.
      data: { payload: Prisma.DbNull, responseBody: null },
    });
    return count;
  }
}
