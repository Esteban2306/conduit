import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { ConversationService } from 'src/bot/conversation/ConversationService';
import { WhatsAppConnectionService } from 'src/channels/whatsapp/WhatsAppConnection.service';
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
  let connections: WhatsAppConnectionService;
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
    connections = new WhatsAppConnectionService(prisma as never, dispatcher);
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
        events: [
          'message.received',
          'handoff.requested',
          'team.notified',
          'handoff.claimed',
          'conversation.stalled',
          'conversation.restarted',
          'conversation.closed',
          'bot.paused',
          'bot.resumed',
          'connection.status',
        ],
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
    await prisma.whatsAppConnection.deleteMany({ where: { tenantId } });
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

  const types = async () => (await deliveries()).map((d) => d.eventType);
  const count = async (type: string) =>
    (await types()).filter((t) => t === type).length;

  it('el traspaso se toma una sola vez, con la primera respuesta del equipo', async () => {
    await service.saveHumanOutbound(conversationId, 'hola, soy del equipo');
    await service.saveHumanOutbound(conversationId, 'otra');
    expect(await count('handoff.claimed')).toBe(1);
  });

  it('pausa y reanudación desde el panel', async () => {
    await service.resumeBot(conversationId, 'panel');
    await service.pauseBot(conversationId, 30, 'nota', 'panel');
    await service.resumeBot(conversationId, 'panel');
    await service.resumeBot(conversationId, 'panel');
    expect(await count('bot.paused')).toBe(1);
    // La primera reanuda la pausa del traspaso; la última no tenía pausa.
    expect(await count('bot.resumed')).toBe(2);
  });

  it('stalled: solo con un mensaje viejo sin responder y una vez por episodio', async () => {
    const stalled = () => service.reportStalled(conversationId, 3, 0);
    const message = (direction: 'INBOUND' | 'OUTBOUND', minutesAgo: number) =>
      prisma.botMessage.create({
        data: {
          tenantId,
          conversationId,
          direction,
          content: 'x',
          createdAt: new Date(Date.now() - minutesAgo * 60_000),
        },
      });
    const expectStalled = async (times: number) => {
      await stalled();
      expect(await count('conversation.stalled')).toBe(times);
    };

    // Respuesta recién salida y mensaje de hace un momento: ritmo normal.
    await prisma.botMessage.deleteMany({ where: { conversationId } });
    await message('OUTBOUND', 30);
    await message('INBOUND', 1);
    await expectStalled(0);

    await message('INBOUND', 20);
    await service.pauseBot(conversationId, 30, 'x', 'spam');
    await expectStalled(0);
    await service.resumeBot(conversationId);

    await service.updateContext(conversationId, {
      contextPatch: { esperaRespuestaEquipo: new Date().toISOString() },
    });
    await expectStalled(0);
    await service.updateContext(conversationId, {
      contextPatch: { esperaRespuestaEquipo: null },
    });

    await expectStalled(1);
    await expectStalled(1);
    await message('OUTBOUND', 15);
    await message('INBOUND', 12);
    await expectStalled(2);
  });

  it('reinicio y cierre, y la secuencia de la conversación no se repite', async () => {
    await service.resetConversation(conversationId, new Date());
    await service.close(conversationId, 'COMPLETED');
    expect(await count('conversation.restarted')).toBe(1);
    expect(await count('conversation.closed')).toBe(1);
    const sequences = (await deliveries()).map(
      (d) => (d.payload as { sequence: number }).sequence,
    );
    expect(sequences).toEqual(sequences.map((_, i) => i + 1));
  });

  it('el estado de una conexión solo se emite al cambiar, sin el QR', async () => {
    const connection = await prisma.whatsAppConnection.create({
      data: { tenantId, name: 'línea' },
    });
    await connections.updateQR(connection.id, 'codigo-de-emparejamiento');
    await connections.updateQR(connection.id, 'otro-codigo');
    await connections.markConnected(connection.id, '573009998877');
    await connections.disconnect(connection.id, tenantId);

    const rows = (await deliveries()).filter(
      (d) => d.eventType === 'connection.status',
    );
    expect(
      rows.map((d) => {
        const body = d.payload as {
          sequence: number;
          data: Record<string, unknown>;
        };
        return [body.sequence, body.data.status];
      }),
    ).toEqual([
      [1, 'CONNECTING'],
      [2, 'CONNECTED'],
      [3, 'DISCONNECTED'],
    ]);
    expect(JSON.stringify(rows)).not.toContain('data:image');
  });
});
