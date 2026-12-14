import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { ConversationService } from 'src/bot/conversation/ConversationService';
import { WebhookDispatcher } from 'src/webhooks/WebhookDispatcher';
import { isolatedInfra } from '../../helpers/isolated-env';
import { createTestPrisma } from '../../helpers/prisma.helper';

const infra = isolatedInfra();
const suite = infra ? describe : describe.skip;

suite('Eventos de conversación contra la base aislada', () => {
  const run = randomUUID().slice(0, 8);
  const tenantId = `it-ev-${run}`;
  const queued: string[] = [];
  let prisma: PrismaClient;
  let service: ConversationService;
  let conversationId: string;

  const deliveries = () =>
    prisma.webhookDelivery.findMany({
      where: { webhook: { tenantId } },
      orderBy: { createdAt: 'asc' },
    });
  const conversation = () =>
    prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });

  beforeAll(async () => {
    prisma = createTestPrisma(infra!.databaseUrl);
    const dispatcher = new WebhookDispatcher(
      prisma as never,
      {
        add: jest.fn((_name: string, job: { deliveryId: string }) => {
          queued.push(job.deliveryId);
          return Promise.resolve();
        }),
      } as never,
    );
    service = new ConversationService(
      prisma as never,
      { publish: jest.fn() } as never,
      dispatcher,
    );
    await prisma.tenant.create({
      data: { id: tenantId, name: tenantId, slug: tenantId },
    });
    const bot = await prisma.botConfig.create({
      data: { tenantId, name: 'bot', systemPrompt: 'x' },
    });
    conversationId = (
      await prisma.conversation.create({
        data: { tenantId, botConfigId: bot.id, phoneNumber: '573001112233' },
      })
    ).id;
    await prisma.webhookEndpoint.create({
      data: {
        tenantId,
        url: 'https://receptor.example/hooks',
        secret: 's',
        events: ['message.received', 'handoff.requested', 'team.notified'],
        payloadVersion: 2,
      },
    });
  });

  afterAll(async () => {
    await prisma.webhookDelivery.deleteMany({
      where: { webhook: { tenantId } },
    });
    await prisma.webhookEndpoint.deleteMany({ where: { tenantId } });
    await prisma.botMessage.deleteMany({ where: { conversationId } });
    await prisma.conversation.deleteMany({ where: { tenantId } });
    await prisma.botConfig.deleteMany({ where: { tenantId } });
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  it('mensaje y entrega se guardan juntos y un duplicado no deja rastro', async () => {
    const options = { waMessageId: `wa-${run}` };
    await service.saveInbound(
      conversationId,
      'hola',
      false,
      undefined,
      options,
    );
    const again = await service.saveInbound(
      conversationId,
      'hola',
      false,
      undefined,
      options,
    );

    expect(again.created).toBe(false);
    const rows = await deliveries();
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({
      type: 'message.received',
      sequence: 1,
      data: { text: 'hola', contact: '573001112233' },
    });
    expect((await conversation()).eventSequence).toBe(1);
    expect(queued).toEqual([rows[0].id]);
  });

  it('la pausa y su evento quedan juntos, y el aviso sigue la secuencia', async () => {
    await service.recordHandoff(conversationId, {
      reason: 'x',
      teamNotified: true,
      pauseMinutes: 60,
    });
    await service.emitEvent(conversationId, 'team.notified', {
      reason: 'foto',
    });

    expect((await conversation()).context).toMatchObject({
      botPauseReason: 'Traspaso: x',
      handoffReason: 'x',
    });
    expect(
      (await deliveries()).map((d) => [
        d.eventType,
        (d.payload as { sequence: number }).sequence,
      ]),
    ).toEqual([
      ['message.received', 1],
      ['handoff.requested', 2],
      ['team.notified', 3],
    ]);
  });
});
