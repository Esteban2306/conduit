import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { QUEUE_NAMES } from 'src/queue/queues';
import { isExposedPlainHttp } from 'src/shared/security/outbound-url';
import { UpdateWebhookDto } from './dto/UpdateWebhook.dto';
import type { WebhookDeliveryJob } from './WebhookDispatcher';
import { isDomainEvent, redactContactData } from './webhook-events';
import { deliveryJobId } from './webhook-jobs';
import { PrismaService } from 'src/shared/prisma.service';
import * as crypto from 'crypto';
import { CreateWebhookDto } from './dto/CreateWebhook.dto';

@Injectable()
export class WebhookService {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUE_NAMES.WEBHOOKS)
    private readonly queue: Queue<WebhookDeliveryJob>,
  ) {}

  async createWebhook(tenantId: string, dto: CreateWebhookDto) {
    const payloadVersion = dto.payloadVersion ?? 1;
    const includeContactData = dto.includeContactData ?? true;
    this.assertDeliverable(
      dto.url,
      dto.events,
      payloadVersion,
      includeContactData,
    );
    const secret = crypto.randomBytes(32).toString('hex');

    return this.prisma.webhookEndpoint.create({
      data: {
        tenantId,
        url: dto.url,
        secret,
        events: dto.events,
        payloadVersion,
        includeContactData,
        isActive: true,
      },
    });
  }

  async findAll(tenantId: string) {
    return this.prisma.webhookEndpoint.findMany({
      where: { tenantId, isActive: true },
      select: {
        id: true,
        url: true,
        events: true,
        payloadVersion: true,
        includeContactData: true,
        isActive: true,
        createdAt: true,
      },
    });
  }

  async update(id: string, tenantId: string, dto: UpdateWebhookDto) {
    const webhook = await this.findOwned(id, tenantId);
    if (!webhook.isActive) throw new ConflictException('Webhook inactivo');
    const events = dto.events ?? (webhook.events as string[]);
    const payloadVersion = dto.payloadVersion ?? webhook.payloadVersion;
    const includeContactData =
      dto.includeContactData ?? webhook.includeContactData;
    this.assertDeliverable(
      webhook.url,
      events,
      payloadVersion,
      includeContactData,
    );
    return this.prisma.webhookEndpoint.update({
      where: { id },
      data: { events, payloadVersion, includeContactData },
      select: {
        id: true,
        url: true,
        events: true,
        payloadVersion: true,
        includeContactData: true,
      },
    });
  }

  /** Vuelve a encolar una entrega que no llegó. */
  async redeliver(webhookId: string, deliveryId: string, tenantId: string) {
    const webhook = await this.findOwned(webhookId, tenantId);
    if (!webhook.isActive) throw new ConflictException('Webhook inactivo');
    const delivery = await this.prisma.webhookDelivery.findFirst({
      where: { id: deliveryId, webhookId },
    });
    if (!delivery) {
      throw new NotFoundException(`Entrega ${deliveryId} no encontrada`);
    }
    if (delivery.deliveredAt) {
      throw new ConflictException('La entrega ya fue recibida');
    }
    if (!delivery.payload) {
      throw new ConflictException('El cuerpo de la entrega ya se borró');
    }
    // Con el job anterior vivo, otro reenvío mandaría el evento dos veces.
    const current = await this.queue.getJob(
      deliveryJobId(deliveryId, delivery.redeliveries),
    );
    const state = current && (await current.getState());
    if (state && state !== 'failed' && state !== 'completed') {
      throw new ConflictException('La entrega todavía se está intentando');
    }
    const redeliveries = delivery.redeliveries + 1;
    const { count } = await this.prisma.webhookDelivery.updateMany({
      where: {
        id: deliveryId,
        deliveredAt: null,
        redeliveries: delivery.redeliveries,
      },
      data: { failedAt: null, redeliveries },
    });
    if (count !== 1) {
      throw new ConflictException('La entrega cambió: vuelve a consultarla');
    }
    await this.queue.add(
      'deliver',
      { deliveryId },
      { jobId: deliveryJobId(deliveryId, redeliveries) },
    );
    return { queued: true };
  }

  private async findOwned(id: string, tenantId: string) {
    const webhook = await this.prisma.webhookEndpoint.findFirst({
      where: { id, tenantId },
    });
    if (!webhook) throw new NotFoundException(`Webhook ${id} no encontrado`);
    return webhook;
  }

  private assertDeliverable(
    url: string,
    events: string[],
    payloadVersion: number,
    includeContactData: boolean,
  ): void {
    const domain = events.filter(isDomainEvent);
    if (domain.length === 0) return;
    if (payloadVersion < 2) {
      throw new BadRequestException(
        `Estos eventos exigen payloadVersion 2: ${domain.join(', ')}`,
      );
    }
    if (includeContactData && isExposedPlainHttp(url)) {
      throw new BadRequestException(
        'Un endpoint que recibe datos de contacto exige https',
      );
    }
  }

  async remove(id: string, tenantId: string) {
    const webhook = await this.prisma.webhookEndpoint.findUnique({
      where: { id, tenantId },
    });
    if (!webhook) throw new NotFoundException(`Webhook ${id} no encontrado`);

    return this.prisma.webhookEndpoint.update({
      where: { id },
      data: { isActive: false },
    });
  }

  async getDeliveries(webhookId: string, tenantId: string) {
    const webhook = await this.prisma.webhookEndpoint.findFirst({
      where: { id: webhookId, tenantId },
    });
    if (!webhook)
      throw new NotFoundException(`Webhook ${webhookId} no encontrado`);

    const deliveries = await this.prisma.webhookDelivery.findMany({
      where: { webhookId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return deliveries.map((delivery) =>
      this.withoutContactData(delivery.eventType, delivery),
    );
  }

  private withoutContactData<
    T extends { payload: Prisma.JsonValue; responseBody: string | null },
  >(eventType: string, delivery: T): T {
    const payload = delivery.payload as {
      data?: Record<string, unknown>;
    } | null;
    if (!isDomainEvent(eventType) || !payload?.data) return delivery;
    return {
      ...delivery,
      // Un receptor puede devolver en su respuesta el cuerpo que recibió.
      responseBody: null,
      payload: {
        ...payload,
        data: redactContactData(payload.data),
      } as Prisma.JsonValue,
    };
  }
}
