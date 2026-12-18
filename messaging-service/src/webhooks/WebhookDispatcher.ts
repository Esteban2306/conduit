import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { MessageStatus, Prisma } from '@prisma/client';
import { PrismaService } from 'src/shared/prisma.service';
import { QUEUE_NAMES } from 'src/queue/queues';
import {
  DomainEventType,
  newEventId,
  OutboundEvent,
  renderPayload,
  subscribes,
} from './webhook-events';
import { deliveryJobId } from './webhook-jobs';

/**
 * Solo se notifican estados terminales: el integrador recibe un único
 * evento final por mensaje. `message.failed` se conserva en el tipo por
 * compatibilidad con suscripciones existentes, pero ya no se emite (los
 * fallos transitorios se reintentan y terminan en `sent` o `dead`).
 */
export type WebhookEvent =
  | 'message.sent'
  | 'message.failed'
  | 'message.dead'
  | 'message.cancelled';

const EVENT_STATUS: Record<WebhookEvent, MessageStatus> = {
  'message.sent': MessageStatus.SENT,
  'message.failed': MessageStatus.FAILED,
  'message.dead': MessageStatus.DEAD,
  'message.cancelled': MessageStatus.CANCELLED,
};

/** Eventos del sistema (no ligados a un mensaje): alertas operativas. */
export type SystemWebhookEvent = 'ops.alert' | VerificationWebhookEvent;

/**
 * Resultado de un especialista (solo vínculos ACTIVE): un evento por
 * veredicto, para que cada tenant elija a cuáles suscribirse, más el cierre
 * de una revisión humana.
 */
export const VERIFICATION_VERDICT_EVENTS = {
  VALID: 'verification.valid',
  INVALID: 'verification.invalid',
  NEEDS_REVIEW: 'verification.needs_review',
  UNREADABLE: 'verification.unreadable',
  NOT_APPLICABLE: 'verification.not_applicable',
  ERROR: 'verification.error',
} as const;
export const VERIFICATION_REVIEWED_EVENT = 'verification.reviewed' as const;

export type VerificationWebhookEvent =
  | (typeof VERIFICATION_VERDICT_EVENTS)[keyof typeof VERIFICATION_VERDICT_EVENTS]
  | typeof VERIFICATION_REVIEWED_EVENT;

export interface WebhookPayload {
  event: WebhookEvent;
  timestamp: string;
  data: {
    messageId: string;
    channel: string;
    recipient: string;
    status: MessageStatus;
    provider?: string;
    providerMessageId?: string;
    error?: string;
    meta?: unknown;
  };
}

export interface ConversationEvent {
  type: DomainEventType;
  tenantId: string;
  conversationId: string;
  data: Record<string, unknown>;
}

export interface WebhookDeliveryJob {
  deliveryId: string;
}

@Injectable()
export class WebhookDispatcher {
  private readonly logger = new Logger(WebhookDispatcher.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUE_NAMES.WEBHOOKS)
    private readonly webhookQueue: Queue<WebhookDeliveryJob>,
  ) {}

  /**
   * Registra una entrega por cada endpoint suscrito y la encola. El cuerpo
   * se congela aquí: todos los reintentos firman y envían exactamente lo
   * mismo, y el id de la entrega viaja como `X-Conduit-Event-Id` para que
   * el receptor deduplique.
   *
   * Nunca lanza: un problema notificando no debe deshacer el envío.
   */
  async dispatch(event: WebhookEvent, messageId: string): Promise<void> {
    try {
      const message = await this.prisma.message.findUnique({
        where: { id: messageId },
      });
      if (!message) return;

      await this.publish(
        {
          id: newEventId(),
          type: event,
          tenantId: message.tenantId,
          occurredAt: message.resolvedAt ?? new Date(),
          aggregateType: 'message',
          aggregateId: message.id,
          sequence: null,
          data: {
            messageId: message.id,
            channel: message.channel,
            recipient: message.recipient,
            status: EVENT_STATUS[event],
            provider: message.provider ?? undefined,
            providerMessageId: message.providerMessageId ?? undefined,
            error: message.lastError ?? undefined,
            meta: message.meta ?? undefined,
          },
        },
        message.id,
      );
    } catch (error) {
      this.logger.error(
        `No fue posible registrar el webhook ${event} del mensaje ${messageId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Alertas operativas del tenant (sesión de WhatsApp caída, respuestas sin
   * entregar). Mismas garantías que `dispatch`: cuerpo congelado, firmado y
   * reintentado; nunca lanza.
   */
  async dispatchSystem(
    tenantId: string,
    event: SystemWebhookEvent,
    data: Record<string, unknown>,
  ): Promise<number> {
    try {
      return await this.publish({
        id: newEventId(),
        type: event,
        tenantId,
        occurredAt: new Date(),
        aggregateType: 'system',
        aggregateId: tenantId,
        sequence: null,
        data,
      });
    } catch (error) {
      this.logger.error(
        `No fue posible registrar el webhook ${event} del tenant ${tenantId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 0;
    }
  }

  /**
   * ¿Hay algún endpoint que pueda recibir eventos nuevos? Mientras no lo haya,
   * las escrituras del bot no cambian en nada. Nunca lanza.
   */
  async tracksDomainEvents(): Promise<boolean> {
    try {
      const endpoint = await this.prisma.webhookEndpoint.findFirst({
        where: { isActive: true, payloadVersion: { gte: 2 } },
        select: { id: true },
      });
      return endpoint !== null;
    } catch {
      return false;
    }
  }

  /**
   * Registra un evento de conversación dentro de la transacción del hecho que
   * lo origina. Devuelve las entregas, que se encolan con `enqueue` una vez
   * confirmada. Sin suscriptores no escribe nada. Sus errores deben propagarse:
   * tras un fallo, Postgres ya abortó la transacción.
   */
  recordInTx(
    tx: Prisma.TransactionClient,
    input: ConversationEvent,
  ): Promise<string[]> {
    // Sin pasar por Prisma `update`: `updatedAt` cuenta como actividad.
    return this.record(
      tx,
      {
        type: input.type,
        tenantId: input.tenantId,
        aggregateType: 'conversation',
        aggregateId: input.conversationId,
        data: { conversationId: input.conversationId, ...input.data },
      },
      () => tx.$queryRaw`
        UPDATE "Conversation" SET "eventSequence" = "eventSequence" + 1
        WHERE id = ${input.conversationId}
        RETURNING "eventSequence"
      `,
    );
  }

  /** Igual que `recordInTx`, para el estado de una conexión de canal. */
  recordConnectionInTx(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string;
      connectionId: string;
      data: Record<string, unknown>;
    },
  ): Promise<string[]> {
    return this.record(
      tx,
      {
        type: 'connection.status',
        tenantId: input.tenantId,
        aggregateType: 'connection',
        aggregateId: input.connectionId,
        data: { connectionId: input.connectionId, ...input.data },
      },
      () => tx.$queryRaw`
        UPDATE "WhatsAppConnection" SET "eventSequence" = "eventSequence" + 1
        WHERE id = ${input.connectionId}
        RETURNING "eventSequence"
      `,
    );
  }

  private async record(
    tx: Prisma.TransactionClient,
    event: Pick<
      OutboundEvent,
      'type' | 'tenantId' | 'aggregateType' | 'aggregateId' | 'data'
    >,
    nextSequence: () => PromiseLike<unknown>,
  ): Promise<string[]> {
    const relevant = await this.subscribers(tx, event.tenantId, event.type);
    if (relevant.length === 0) return [];

    const [row] = (await nextSequence()) as Array<{ eventSequence: number }>;
    return this.createDeliveries(tx, relevant, {
      ...event,
      id: newEventId(),
      occurredAt: new Date(),
      sequence: row?.eventSequence ?? null,
    });
  }

  /** Nunca lanza: lo que no se pueda encolar lo recoge el barrido. */
  async enqueue(deliveryIds: string[]): Promise<void> {
    for (const deliveryId of deliveryIds) {
      try {
        await this.webhookQueue.add(
          'deliver',
          { deliveryId },
          { jobId: deliveryJobId(deliveryId) },
        );
      } catch (error) {
        this.logger.warn(
          `Entrega ${deliveryId} sin encolar, la recogerá el barrido: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * Una entrega por endpoint suscrito, cada una con su formato, y todas con
   * el mismo id de evento. Devuelve cuántas se registraron.
   */
  private async publish(
    event: OutboundEvent,
    messageId?: string,
  ): Promise<number> {
    const relevant = await this.subscribers(
      this.prisma,
      event.tenantId,
      event.type,
    );
    // Primero todas las filas: si Redis falla, el barrido las encola después.
    const created = await this.createDeliveries(
      this.prisma,
      relevant,
      event,
      messageId,
    );
    await this.enqueue(created);
    return relevant.length;
  }

  private async subscribers(
    client: Prisma.TransactionClient,
    tenantId: string,
    type: string,
  ) {
    const webhooks = await client.webhookEndpoint.findMany({
      where: { tenantId, isActive: true },
      select: {
        id: true,
        events: true,
        payloadVersion: true,
        includeContactData: true,
      },
    });
    return webhooks.filter((w) => subscribes(w, type));
  }

  private async createDeliveries(
    client: Prisma.TransactionClient,
    endpoints: Awaited<ReturnType<WebhookDispatcher['subscribers']>>,
    event: OutboundEvent,
    messageId?: string,
  ): Promise<string[]> {
    const dispatchedAt = new Date();
    const created: string[] = [];
    for (const webhook of endpoints) {
      const delivery = await client.webhookDelivery.create({
        data: {
          tenantId: event.tenantId,
          webhookId: webhook.id,
          ...(messageId && { messageId }),
          eventId: event.id,
          eventType: event.type,
          payload: renderPayload(
            webhook,
            event,
            dispatchedAt,
          ) as Prisma.InputJsonValue,
          attempts: 0,
        },
      });
      created.push(delivery.id);
    }
    return created;
  }
}
