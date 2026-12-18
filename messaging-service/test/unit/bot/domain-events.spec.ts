import { Prisma } from '@prisma/client';
import { ConversationService } from 'src/bot/conversation/ConversationService';
import { WebhookDispatcher } from 'src/webhooks/WebhookDispatcher';

function world(
  endpoint: { events: string[]; payloadVersion: number },
  options: { duplicate?: boolean; brokenOutbox?: boolean } = {},
) {
  const deliveries: { eventType: string; payload: Record<string, unknown> }[] =
    [];
  const queued: unknown[] = [];
  let sequence = 0;
  const conversation = { tenantId: 't1', phoneNumber: '573001112233' };
  const tx = {
    conversation: {
      update: jest.fn().mockResolvedValue(conversation),
      findUnique: jest.fn().mockResolvedValue(conversation),
    },
    botMessage: {
      create: jest.fn(() =>
        options.duplicate
          ? Promise.reject(
              new Prisma.PrismaClientKnownRequestError('duplicado', {
                code: 'P2002',
                clientVersion: 'x',
              }),
            )
          : Promise.resolve({ id: 'm1' }),
      ),
    },
    webhookEndpoint: {
      findFirst: jest
        .fn()
        .mockResolvedValue(endpoint.payloadVersion >= 2 ? { id: 'w1' } : null),
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'w1', includeContactData: true, ...endpoint },
        ]),
    },
    webhookDelivery: {
      create: jest.fn(({ data }: { data: (typeof deliveries)[number] }) => {
        if (options.brokenOutbox) return Promise.reject(new Error('sin base'));
        deliveries.push(data);
        return Promise.resolve({ id: `d${deliveries.length}` });
      }),
    },
    $queryRaw: jest.fn(() => Promise.resolve([{ eventSequence: ++sequence }])),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn(
      (work: ((client: typeof tx) => unknown) | Promise<unknown>[]) =>
        Array.isArray(work) ? Promise.all(work) : work(tx),
    ),
  };
  const dispatcher = new WebhookDispatcher(
    prisma as never,
    {
      add: jest.fn((_n: string, job: unknown) => {
        queued.push(job);
        return Promise.resolve();
      }),
    } as never,
  );
  const service = new ConversationService(
    prisma as never,
    { publish: jest.fn() } as never,
    dispatcher,
  );
  return { service, deliveries, queued, tx, prisma };
}

const subscribed = {
  events: ['message.received', 'handoff.requested'],
  payloadVersion: 2,
};

describe('message.received', () => {
  it('se registra con el mensaje, con secuencia, y se encola después', async () => {
    const w = world(subscribed);
    await w.service.saveInbound('c1', 'hola');
    expect(w.deliveries).toHaveLength(1);
    expect(w.deliveries[0].payload).toMatchObject({
      type: 'message.received',
      aggregateId: 'c1',
      sequence: 1,
      data: { messageId: 'm1', text: 'hola', contact: '573001112233' },
    });
    expect(w.queued).toEqual([{ deliveryId: 'd1' }]);
  });

  it("un endpoint con '*' en formato 1 no recibe nada ni gasta secuencia", async () => {
    const w = world({ events: ['*'], payloadVersion: 1 });
    await w.service.saveInbound('c1', 'hola');
    expect(w.deliveries).toHaveLength(0);
    expect(w.tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('un mensaje duplicado no emite', async () => {
    const w = world(subscribed, { duplicate: true });
    await expect(w.service.saveInbound('c1', 'hola')).resolves.toEqual({
      created: false,
      message: null,
    });
    expect(w.deliveries).toHaveLength(0);
    expect(w.queued).toHaveLength(0);
  });
});

describe('el evento nunca cuesta el hecho', () => {
  it('sin suscriptores se usa la escritura de siempre', async () => {
    const w = world({ events: ['*'], payloadVersion: 1 });
    await w.service.saveInbound('c1', 'hola');
    // escritura de siempre: sin consultar ni registrar eventos de webhook
    expect(w.tx.webhookEndpoint.findMany).not.toHaveBeenCalled();
    expect(w.tx.webhookDelivery.create).not.toHaveBeenCalled();
    expect(w.tx.webhookEndpoint.findMany).not.toHaveBeenCalled();
  });

  it('si registrar el evento falla, el mensaje se guarda igual', async () => {
    const w = world(subscribed, { brokenOutbox: true });
    await expect(w.service.saveInbound('c1', 'hola')).resolves.toEqual({
      created: true,
      message: { id: 'm1' },
    });
  });

  it('si registrar el evento falla, la pausa se escribe igual', async () => {
    const w = world(subscribed, { brokenOutbox: true });
    await w.service.recordHandoff('c1', {
      reason: 'x',
      teamNotified: true,
      pauseMinutes: 60,
    });
    expect(w.tx.$executeRaw).toHaveBeenCalledTimes(2);
  });
});

const everything = {
  events: [
    'conversation.closed',
    'conversation.restarted',
    'bot.paused',
    'handoff.claimed',
  ],
  payloadVersion: 2,
};

describe('conversación y pausa', () => {
  it('una pausa del panel lleva el código y deja el texto libre redactable', async () => {
    const w = world(everything);
    await w.service.pauseBot('c1', 30, 'llamar a Ana', 'panel');
    expect(w.deliveries[0].payload).toMatchObject({
      type: 'bot.paused',
      data: { source: 'panel', text: 'llamar a Ana' },
    });
  });

  it('una pausa automática no lleva texto', async () => {
    const w = world(everything);
    await w.service.pauseBot('c1', 30, 'Spam (x)', 'spam');
    expect(w.deliveries[0].payload.data).not.toHaveProperty('text');
  });

  it('empezar de cero emite restarted', async () => {
    const w = world(everything);
    await w.service.resetConversation('c1', new Date());
    expect(w.deliveries[0].eventType).toBe('conversation.restarted');
  });

  it('el traspaso solo se toma si la marca cambió una fila', async () => {
    const w = world(everything);
    w.tx.$executeRaw.mockResolvedValueOnce(0);
    await w.service.claimHandoff('c1');
    expect(w.deliveries).toHaveLength(0);
    await w.service.claimHandoff('c1');
    expect(w.deliveries[0].eventType).toBe('handoff.claimed');
  });

  it('sin suscriptores no se marca nada en el contexto', async () => {
    const w = world({ events: ['*'], payloadVersion: 1 });
    await w.service.claimHandoff('c1');
    await w.service.reportStalled('c1', 3, 10);
    expect(w.tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('handoff.requested', () => {
  it('pausa, marca y evento van en la misma transacción', async () => {
    const w = world(subscribed);
    await w.service.recordHandoff('c1', {
      reason: 'x',
      teamNotified: true,
      pauseMinutes: 60,
    });
    expect(w.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(w.deliveries[0].payload).toMatchObject({
      type: 'handoff.requested',
      data: { paused: true, teamNotified: true, reason: 'x' },
    });
  });
});
